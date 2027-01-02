// What GitHub knows about our updates, for the Updates page: Renovate's open
// pull requests with their checks and review facts, the ones merged this
// week, the ones we closed on purpose, and the newest Talos and Kubernetes.
//
// The repo is public, so this needs no token. Without one GitHub allows 60
// requests an hour for the whole home connection, so each run reads the list
// (1 request) and looks closer only at pull requests that changed, and stops
// early when little is left. Everything is kept as one saved copy
// (source_snapshots), which the web pods read; they never call GitHub.
//
// Anyone can open a pull request or comment on a public repo. Only Renovate's
// own pull requests count, and facts are taken only from comments by
// github-actions[bot] (scripts/ci/upgrade-review/data.jq, upstream-deps.py).
//
// Egress: the collector's CiliumNetworkPolicy allows api.github.com.
import { eq } from "drizzle-orm";
import { sourceSnapshots } from "../db/schema.ts";
import type { DB } from "./apply.ts";

const API = "https://api.github.com";
const REPO = process.env.GITHUB_REPO ?? "IonBlaster77/homelab";
/** Renovate's "Dependency Dashboard" issue. */
const DASHBOARD_ISSUE = 1;
/** Leave this much of the hourly allowance for everything else at home. */
const KEEP_FREE = 20;
const HOUR = 3_600_000;
const DETAILS_MAX_AGE = 6 * HOUR;
export const SNAPSHOT = "updates";

export interface ReviewFacts {
  restarts: number;
  downtime: number;
  immutable: number;
  lost: number;
  migrations: boolean;
  data: boolean;
  /** Null: nothing could be compared. */
  vulns: { fixed: number; introduced: number; fixedKev: number } | null;
  stale: { file: string; runs: string; upstream: string }[];
  builds: string[];
  related: number[];
}

export interface HoldCheck {
  rule: string;
  hold: boolean;
  text: string;
}

export interface UpdateDetails {
  readAt: string;
  sha: string;
  updatedAt: string;
  checks: { failed: string[]; running: string[]; passed: number };
  conflict: boolean;
  review: ReviewFacts | null;
  holds: HoldCheck[] | null;
}

export interface UpdatePr {
  number: number;
  title: string;
  name: string;
  from: string[];
  to: string | null;
  labels: string[];
  createdAt: string;
  updatedAt: string;
  sha: string;
  /** Null until read for the first time. */
  details: UpdateDetails | null;
}

export interface UpdatesSnapshot {
  open: UpdatePr[];
  merged: { number: number; name: string; to: string | null; at: string }[];
  skipped: { number: number | null; name: string; to: string | null }[];
  releases: { talos: string | null; kubernetes: string[] };
  /** When the parts that change slowly were last read. */
  hourlyAt: string | null;
  releasesAt: string | null;
}

export const EMPTY: UpdatesSnapshot = { open: [], merged: [], skipped: [], releases: { talos: null, kubernetes: [] }, hourlyAt: null, releasesAt: null };

const version = (v: string) => v.replace(/^v(?=\d)/, "");

/** "chore(deps): update ghcr.io/x/bazarr docker tag to v1.6.3" -> bazarr, 1.6.3. */
export function parseTitle(title: string): { name: string; to: string | null } {
  const t = title
    .replace(/^\w+(\([^)]*\))?!?: /, "")
    .replace(/^update /i, "")
    .replace(/^(dependency|helm release|docker image) /i, "");
  const m = /^(.*?)(?: docker tag| digest)?(?: to (\S+))?$/.exec(t)!;
  const name = m[1]!;
  return { name: name.startsWith("@") || name.includes(" ") ? name : name.split("/").at(-1)!, to: m[2] ? version(m[2]) : null };
}

/** The versions in Renovate's table: "| pkg | minor | `1.2` → `1.3` |". */
export function parseChanges(body: string): { from: string[]; to: string[] } {
  const from = new Set<string>();
  const to = new Set<string>();
  for (const line of body.split("\n")) {
    const m = line.startsWith("|") && /`([^`\s]+)` → `([^`\s]+)`/.exec(line);
    if (m) from.add(version(m[1]!)), to.add(version(m[2]!));
  }
  return { from: [...from], to: [...to] };
}

/** The JSON in `<!-- <marker> {...} -->`, or null. */
function hidden(body: string, marker: string): Record<string, unknown> | null {
  const start = body.indexOf(`<!-- ${marker} `);
  const end = start < 0 ? -1 : body.indexOf(" -->", start);
  if (end < 0) return null;
  try {
    const d = JSON.parse(body.slice(start + marker.length + 6, end)) as Record<string, unknown>;
    return d.v === 1 ? d : null;
  } catch {
    return null;
  }
}

const isNumber = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isText = (x: unknown): x is string => typeof x === "string";

/** Null unless every field is what we expect: half-read facts could hide a restart. */
export function parseReview(body: string): ReviewFacts | null {
  const d = hidden(body, "upgrade-review-data");
  if (!d) return null;
  const v = d.vulns as Record<string, unknown> | null;
  const ok =
    [d.restarts, d.downtime, d.immutable, d.lost].every(isNumber) &&
    typeof d.migrations === "boolean" &&
    typeof d.data === "boolean" &&
    (v === null || (typeof v === "object" && [v.fixed, v.introduced, v.fixedKev].every(isNumber))) &&
    Array.isArray(d.stale) &&
    d.stale.every((s: Record<string, unknown>) => isText(s?.file) && isText(s.runs) && isText(s.upstream)) &&
    Array.isArray(d.builds) &&
    d.builds.every(isText) &&
    Array.isArray(d.related) &&
    d.related.every(isNumber);
  if (!ok) return null;
  const { restarts, downtime, immutable, lost, migrations, data, vulns, stale, builds, related } = d as unknown as ReviewFacts;
  return { restarts, downtime, immutable, lost, migrations, data, vulns, stale, builds, related };
}

export function parseHolds(body: string): HoldCheck[] | null {
  const c = hidden(body, "upstream-deps-data")?.checks;
  if (!Array.isArray(c) || !c.every((x: Record<string, unknown>) => isText(x?.rule) && typeof x.hold === "boolean" && isText(x.text))) return null;
  return (c as HoldCheck[]).map(({ rule, hold, text }) => ({ rule, hold, text }));
}

/** Renovate's dashboard, "PR Closed (Blocked)": updates we closed, so it stopped offering them. */
export function parseSkipped(body: string): UpdatesSnapshot["skipped"] {
  const section = body.split(/^## /m).find((s) => s.startsWith("PR Closed (Blocked)")) ?? "";
  return [...section.matchAll(/<!-- recreate-branch=[^>]*-->\[([^\]]+)\](?:\(\S*?\/pull\/(\d+)\))?/g)].map((m) => ({ number: m[2] ? Number(m[2]) : null, ...parseTitle(m[1]!) }));
}

interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
}

export function sumChecks(runs: CheckRun[]): UpdateDetails["checks"] {
  const names = (pred: (r: CheckRun) => boolean) => [...new Set(runs.filter(pred).map((r) => r.name))].sort();
  return {
    running: names((r) => r.status !== "completed"),
    failed: names((r) => r.status === "completed" && !["success", "skipped", "neutral"].includes(r.conclusion ?? "")),
    passed: runs.filter((r) => r.conclusion === "success").length,
  };
}

/** Look again: never read, changed, checks unfinished, or read long ago (check results don't touch updatedAt). */
export function needsDetails(pr: Pick<UpdatePr, "sha" | "updatedAt" | "details">, now: Date): boolean {
  const d = pr.details;
  return !d || d.sha !== pr.sha || d.updatedAt !== pr.updatedAt || d.checks.running.length > 0 || d.checks.passed === 0 || now.getTime() - Date.parse(d.readAt) > DETAILS_MAX_AGE;
}

type Get = <T>(path: string) => Promise<T>;

export class LowAllowance extends Error {}

/** One GET helper per run, so it can stop before the hourly allowance is used up. */
export function client(fetcher: typeof fetch = fetch): { get: Get; left: () => number | null } {
  let left: number | null = null;
  return {
    left: () => left,
    get: async <T>(path: string) => {
      const search = path.startsWith("/search/"); // its own allowance, per minute
      if (!search && left !== null && left <= KEEP_FREE) throw new LowAllowance(`only ${left} GitHub requests left this hour`);
      const res = await fetcher(API + path, {
        signal: AbortSignal.timeout(20_000),
        headers: { "User-Agent": "atlas-collector", Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      });
      const remaining = res.headers.get("x-ratelimit-remaining");
      if (!search && remaining !== null) left = Number(remaining);
      if (!res.ok) throw new Error(`GitHub ${path.split("?")[0]}: HTTP ${res.status}`);
      return (await res.json()) as T;
    },
  };
}

interface ApiPr {
  number: number;
  title: string;
  body: string | null;
  user: { login: string } | null;
  labels: { name: string }[];
  created_at: string;
  updated_at: string;
  head: { sha: string; repo: { full_name: string } | null };
}

/** Only Renovate's, and only from this repo's own branches. */
export function openUpdates(list: ApiPr[], before: UpdatePr[], repo = REPO): UpdatePr[] {
  const old = new Map(before.map((p) => [p.number, p.details]));
  return list
    .filter((p) => p.user?.login === "renovate[bot]" && p.head.repo?.full_name === repo)
    .map((p) => {
      const t = parseTitle(p.title);
      const c = parseChanges(p.body ?? "");
      return {
        number: p.number,
        title: p.title,
        name: t.name,
        from: c.from,
        to: t.to ?? (c.to.length === 1 ? c.to[0]! : null),
        labels: p.labels.map((l) => l.name),
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        sha: p.head.sha,
        details: old.get(p.number) ?? null,
      };
    });
}

async function readDetails(get: Get, pr: UpdatePr, now: Date): Promise<UpdateDetails> {
  const [runs, comments, full] = await Promise.all([
    get<{ check_runs: CheckRun[] }>(`/repos/${REPO}/commits/${pr.sha}/check-runs?per_page=100`),
    get<{ user: { login: string } | null; body: string }[]>(`/repos/${REPO}/issues/${pr.number}/comments?per_page=100`),
    get<{ mergeable: boolean | null }>(`/repos/${REPO}/pulls/${pr.number}`),
  ]);
  const ours = comments.filter((c) => c.user?.login === "github-actions[bot]").map((c) => c.body);
  const first = <T>(f: (b: string) => T | null) => ours.map(f).find((x) => x !== null) ?? null;
  return { readAt: now.toISOString(), sha: pr.sha, updatedAt: pr.updatedAt, checks: sumChecks(runs.check_runs), conflict: full.mergeable === false, review: first(parseReview), holds: first(parseHolds) };
}

export interface UpdatesStats extends Record<string, unknown> {
  open: number;
  read: number;
  left: number | null;
  errors: string[];
}

/**
 * The new copy. Throws only if the list itself can't be read; anything else
 * that fails keeps its previous value and is listed in `errors`.
 */
export async function readUpdates(before: UpdatesSnapshot, now: Date, api = client()): Promise<{ data: UpdatesSnapshot; stats: UpdatesStats }> {
  const errors: string[] = [];
  const data: UpdatesSnapshot = { ...before, open: openUpdates(await api.get<ApiPr[]>(`/repos/${REPO}/pulls?state=open&per_page=100`), before.open) };
  const due = (at: string | null, age: number) => !at || now.getTime() - Date.parse(at) >= age;
  const attempt = async (what: string, f: () => Promise<void>) => {
    try {
      await f();
      return true;
    } catch (e) {
      errors.push(`${what}: ${String(e)}`);
      return false;
    }
  };

  // Longest ago first, so a short allowance still gets round to all of them.
  const todo = data.open.filter((p) => needsDetails(p, now)).sort((a, b) => (a.details?.readAt ?? "").localeCompare(b.details?.readAt ?? ""));
  let read = 0;
  for (const pr of todo) {
    if (!(await attempt(`#${pr.number}`, async () => void (pr.details = await readDetails(api.get, pr, now))))) break;
    read++;
  }

  if (due(before.hourlyAt, HOUR)) {
    const since = new Date(now.getTime() - 8 * 24 * HOUR).toISOString().slice(0, 10);
    const q = encodeURIComponent(`repo:${REPO} is:pr is:merged label:renovate merged:>=${since}`);
    const ok = await attempt("merged", async () => {
      const r = await api.get<{ items: { number: number; title: string; pull_request: { merged_at: string } }[] }>(`/search/issues?q=${q}&per_page=100`);
      data.merged = r.items.map((i) => ({ number: i.number, ...parseTitle(i.title), at: i.pull_request.merged_at })).sort((a, b) => b.at.localeCompare(a.at));
    });
    const ok2 = await attempt("skipped", async () => {
      data.skipped = parseSkipped((await api.get<{ body: string | null }>(`/repos/${REPO}/issues/${DASHBOARD_ISSUE}`)).body ?? "");
    });
    if (ok && ok2) data.hourlyAt = now.toISOString();
  }
  if (due(before.releasesAt, 6 * HOUR)) {
    const ok = await attempt("releases", async () => {
      const [talos, k8s] = await Promise.all([
        api.get<{ tag_name: string }>("/repos/siderolabs/talos/releases/latest"),
        api.get<{ tag_name: string; prerelease: boolean; draft: boolean }[]>("/repos/kubernetes/kubernetes/releases?per_page=60"),
      ]);
      data.releases = { talos: version(talos.tag_name), kubernetes: k8s.filter((r) => !r.prerelease && !r.draft && /^v\d+\.\d+\.\d+$/.test(r.tag_name)).map((r) => version(r.tag_name)) };
    });
    if (ok) data.releasesAt = now.toISOString();
  }
  return { data, stats: { open: data.open.length, read, left: api.left(), errors } };
}

/** One collector run's part: read, then replace the saved copy. A failed read keeps the old copy and its age. */
export async function collectUpdates(db: DB, now: Date, api = client()): Promise<UpdatesStats> {
  const [row] = await db.select().from(sourceSnapshots).where(eq(sourceSnapshots.name, SNAPSHOT));
  const { data, stats } = await readUpdates({ ...EMPTY, ...(row?.data as Partial<UpdatesSnapshot> | undefined) }, now, api);
  await db
    .insert(sourceSnapshots)
    .values({ name: SNAPSHOT, data, fetchedAt: now })
    .onConflictDoUpdate({ target: sourceSnapshots.name, set: { data, fetchedAt: now } });
  return stats;
}
