// Grype, the second scanner. A daily job (trivy-operator/scripts/grype_scan.py)
// checks the same package lists as Trivy and sends its result here. It is kept
// as one row (source_snapshots, "grype") and merged into every run's snapshot,
// so a flaw both know is one finding, marked "both".
//
// What Grype adds is deliberately narrow:
//   - an update Trivy doesn't have at all: a finding of its own ("grype");
//   - a fix for a flaw Trivy lists without one: filled in on Trivy's finding.
// Flaws without a fix that only Grype lists are counted, not listed.
import { eq } from "drizzle-orm";
import { sourceSnapshots } from "../db/schema.ts";
import type { DB } from "./apply.ts";
import { findingKey, type CurrentFinding, type Snapshot } from "./snapshot.ts";
import { containerKey, type ContainerRef } from "./waiting.ts";

export const GRYPE = "grype";
/** ~15,000 flaws are about 5 MB. */
export const MAX_BYTES = 32 * 1024 * 1024;

export interface GrypeFlaw {
  id: string;
  /** Other names of the same flaw (GHSA, GO, CVE). */
  aliases: string[];
  pkg: string;
  version: string;
  type: string;
  severity: string;
  /** Empty: no fix. */
  fix: string;
  score: number | null;
  title: string;
  link: string;
}
export interface GrypeImage {
  digest: string;
  /** namespace/name of what ran it, as in Trivy's reports. Ignore rules can differ by workload. */
  workloads: string[];
  found: GrypeFlaw[];
}
export interface GrypeResult {
  databaseBuilt: string;
  version: string;
  running: number;
  failed: number;
  images: GrypeImage[];
}

/** Takes only what is known to be there; anything else is refused as a whole. */
export function parseGrype(x: unknown): GrypeResult {
  const bad = (what: string): never => {
    throw new Error(`not a Grype result: ${what}`);
  };
  const o = (v: unknown, what: string) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(what));
  const arr = (v: unknown, what: string) => (Array.isArray(v) ? (v as unknown[]) : bad(what));
  const str = (v: unknown, what: string) => (typeof v === "string" ? v.slice(0, 1000) : bad(what));
  const num = (v: unknown, what: string) => (typeof v === "number" && Number.isFinite(v) ? v : bad(what));
  const r = o(x, "no object");
  const built = str(r.databaseBuilt, "databaseBuilt");
  if (Number.isNaN(Date.parse(built))) bad("databaseBuilt");
  const images = arr(r.images, "images").map((i): GrypeImage => {
    const im = o(i, "image");
    const digest = str(im.digest, "digest");
    if (!/^sha256:[0-9a-f]{64}$/.test(digest)) bad("digest");
    return {
      digest,
      workloads: arr(im.workloads, "workloads").map((w) => str(w, "workload")),
      found: arr(im.found, "found").map((v): GrypeFlaw => {
        const f = o(v, "flaw");
        const severity = str(f.severity, "severity");
        if (!["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"].includes(severity)) bad("severity");
        const link = str(f.link, "link");
        return {
          id: str(f.id, "id") || bad("id"),
          aliases: arr(f.aliases, "aliases").map((a) => str(a, "alias")),
          pkg: str(f.pkg, "pkg") || bad("pkg"),
          version: str(f.version, "version"),
          type: str(f.type, "type"),
          severity,
          fix: str(f.fix, "fix"),
          score: f.score === null ? null : num(f.score, "score"),
          title: str(f.title, "title"),
          // Shown as a link, so nothing but a web address.
          link: link.startsWith("https://") ? link : "",
        };
      }),
    };
  });
  if (images.length === 0) bad("no images");
  return { databaseBuilt: new Date(built).toISOString(), version: str(r.version, "version"), running: num(r.running, "running"), failed: num(r.failed, "failed"), images };
}

export interface SavedGrype {
  data: GrypeResult;
  at: Date;
}
export async function savedGrype(db: DB): Promise<SavedGrype | null> {
  const [row] = await db.select().from(sourceSnapshots).where(eq(sourceSnapshots.name, GRYPE));
  return row ? { data: row.data as GrypeResult, at: row.fetchedAt } : null;
}

/** Saves a result. One with far fewer images than the last is refused: it would say nothing about the rest. */
export async function saveGrype(db: DB, data: GrypeResult, now: Date) {
  const before = await savedGrype(db);
  if (before && data.images.length < before.data.images.length * 0.5) throw new Error(`only ${data.images.length} images, the last result had ${before.data.images.length}`);
  await db
    .insert(sourceSnapshots)
    .values({ name: GRYPE, data, fetchedAt: now })
    .onConflictDoUpdate({ target: sourceSnapshots.name, set: { data, fetchedAt: now } });
}

/** "1:2.3-1" and "2.3-1" are the same: the scanners don't both give the epoch. */
const bare = (version: string | null) => (version ?? "").replace(/^\d+:/, "");
const SEVERITY_RANK: Record<string, number> = { UNKNOWN: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

export interface GrypeStats {
  /** Findings both scanners have. */
  both: number;
  /** Findings only Grype has. */
  added: number;
  /** Findings of Trivy's that got their fix from Grype. */
  fixAdded: number;
  /** Updates Trivy lists too, for another flaw. */
  sameUpdate: number;
  /** Flaws only Grype has, without a fix: one per flaw, package and image. */
  withoutFix: number;
  imagesNotChecked: number;
}

/**
 * Adds Grype's result to a snapshot of Trivy's reports, in place. Returns what
 * it did, and which containers Grype hasn't seen yet (an image that is newer
 * than its last run): nothing can be said about their Grype findings.
 */
export function mergeGrype(snap: Snapshot, result: GrypeResult | null): { stats: GrypeStats; unseen: (c: ContainerRef) => boolean } {
  const stats: GrypeStats = { both: 0, added: 0, fixAdded: 0, sameUpdate: 0, withoutFix: 0, imagesNotChecked: 0 };
  const unseen = new Set<string>();
  const byDigest = Map.groupBy(result?.images ?? [], (i) => i.digest);

  // Trivy's findings per image digest: by flaw, and the packages with an update.
  const flaws = new Map<string, Map<string, CurrentFinding[]>>();
  const updates = new Map<string, Set<string>>();
  const trivys = [...snap.findings.values()];
  for (const f of trivys)
    for (const s of f.sightings) {
      const byId = flaws.get(s.imageDigest) ?? new Map<string, CurrentFinding[]>();
      flaws.set(s.imageDigest, byId);
      const same = byId.get(f.vulnId);
      if (!same) byId.set(f.vulnId, [f]);
      else if (!same.includes(f)) same.push(f);
      if (!f.fixedVersion) continue;
      const u = updates.get(s.imageDigest) ?? new Set<string>();
      updates.set(s.imageDigest, u.add(`${f.pkgName}|${bare(s.installedVersion)}`));
    }

  const both = new Set<CurrentFinding>();
  const fixed = new Map<CurrentFinding, string>();
  const added = new Set<string>();
  const sameUpdate = new Set<string>();
  const withoutFix = new Set<string>();
  const notChecked = new Set<string>();
  for (const c of snap.containers) {
    const here = byDigest.get(c.imageDigest);
    if (!here) {
      unseen.add(containerKey(c));
      notChecked.add(c.imageDigest);
      continue;
    }
    const image = here.find((i) => i.workloads.includes(`${c.namespace}/${c.reportedName}`)) ?? here[0]!;
    for (const g of image.found) {
      const hits = [g.id, ...g.aliases].flatMap((id) => flaws.get(c.imageDigest)?.get(id) ?? []);
      if (hits.length) {
        for (const h of hits) both.add(h);
        if (g.fix && hits.every((h) => !h.fixedVersion)) for (const h of hits) if (h.pkgName === g.pkg) fixed.set(h, g.fix);
        continue;
      }
      const what = `${c.imageDigest}|${g.id}|${g.pkg}|${g.version}`;
      if (!g.fix) {
        withoutFix.add(what);
        continue;
      }
      if (updates.get(c.imageDigest)?.has(`${g.pkg}|${bare(g.version)}`)) {
        sameUpdate.add(what);
        continue;
      }
      const key = findingKey(c.imageRegistry, c.imageRepository, g.id, g.pkg);
      let f = snap.findings.get(key);
      if (!f) {
        f = {
          key,
          imageRegistry: c.imageRegistry,
          imageRepository: c.imageRepository,
          vulnId: g.id,
          pkgName: g.pkg,
          pkgType: g.type || null,
          severity: g.severity,
          title: g.title || null,
          score: g.score,
          primaryLink: g.link || null,
          links: g.link ? [g.link] : [],
          fixedVersion: g.fix,
          publishedAt: null,
          imageTags: new Set(),
          sightings: [],
          scanners: "grype",
        };
        snap.findings.set(key, f);
      } else if (f.scanners !== "grype") {
        // Trivy has it in another version of this image: one finding, both know it.
        both.add(f);
      } else if ((SEVERITY_RANK[g.severity] ?? 0) > (SEVERITY_RANK[f.severity] ?? 0)) f.severity = g.severity;
      added.add(key);
      f.imageTags.add(`${c.imageRegistry}/${c.imageRepository}:${c.imageTag}`);
      if (!f.sightings.some((s) => containerKey(s) === containerKey(c) && s.imageDigest === c.imageDigest))
        f.sightings.push({ namespace: c.namespace, workloadKind: c.workloadKind, workloadName: c.workloadName, container: c.container, imageTag: c.imageTag, imageDigest: c.imageDigest, installedVersion: g.version });
    }
  }
  for (const f of trivys) {
    if (both.has(f)) f.scanners = "both";
    // Seen in an image Grype has checked, and not by Grype. Otherwise what was
    // known before stays (undefined).
    else if (f.sightings.every((s) => byDigest.has(s.imageDigest))) f.scanners = "trivy";
  }
  for (const [f, fix] of fixed) f.fixedVersion = fix;
  return {
    stats: { both: both.size, added: [...added].filter((k) => snap.findings.get(k)!.scanners === "grype").length, fixAdded: fixed.size, sameUpdate: sameUpdate.size, withoutFix: withoutFix.size, imagesNotChecked: notChecked.size },
    unseen: (c) => !result || unseen.has(containerKey(c)),
  };
}
