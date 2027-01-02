// Grype beside Trivy (src/collector/grype.ts): one finding per flaw, and
// nothing closed because Grype hasn't looked. Same in-process Postgres as
// collector.test.ts.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Pool } from "pg";
import { freshness } from "../src/api/security.ts";
import { applySnapshot, type DB } from "../src/collector/apply.ts";
import { mergeGrype, parseGrype, savedGrype, saveGrype, type GrypeFlaw, type GrypeResult } from "../src/collector/grype.ts";
import type { VulnerabilityReport } from "../src/collector/k8s.ts";
import { buildSnapshot } from "../src/collector/snapshot.ts";
import { MIGRATIONS_DIR } from "../src/db/client.ts";
import * as schema from "../src/db/schema.ts";
import { findings } from "../src/db/schema.ts";

const NOW = new Date("2027-01-02T10:00:00Z");
const digest = (n: number) => `sha256:${String(n).repeat(64)}`;
/** [flaw, package, fix] */
type V = [string, string, string?];
const report = (name: string, d: string, vulns: V[], repo = "acme/web"): VulnerabilityReport => ({
  metadata: { name, namespace: "demo", labels: { "trivy-operator.resource.kind": "StatefulSet", "trivy-operator.resource.name": name, "trivy-operator.resource.namespace": "demo", "trivy-operator.container.name": "app" } },
  report: { registry: { server: "ghcr.io" }, artifact: { repository: repo, tag: "1", digest: d }, updateTimestamp: NOW.toISOString(), vulnerabilities: vulns.map(([id, pkg, fix]) => ({ vulnerabilityID: id, resource: pkg, installedVersion: "1:1.0-1", fixedVersion: fix ?? "", severity: "HIGH" })) },
});
const g = (id: string, pkg: string, fix = "", over: Partial<GrypeFlaw> = {}): GrypeFlaw => ({ id, aliases: [], pkg, version: "1.0-1", type: "deb", severity: "HIGH", fix, score: 7.5, title: id, link: `https://example.org/${id}`, ...over });
const result = (images: [string, GrypeFlaw[], string[]?][]): GrypeResult => ({ databaseBuilt: NOW.toISOString(), version: "0", running: images.length, failed: 0, images: images.map(([d, found, workloads]) => ({ digest: d, workloads: workloads ?? ["demo/web"], found })) });
const merged = (reports: VulnerabilityReport[], r: GrypeResult | null) => {
  const snap = buildSnapshot(reports, []);
  return { snap, ...mergeGrype(snap, r), by: () => Object.fromEntries([...snap.findings.values()].map((f) => [`${f.vulnId} ${f.pkgName}`, [f.scanners, f.fixedVersion]])) };
};

let pg: PGlite;
let db: DB;
beforeEach(async () => {
  pg = new PGlite();
  const d = drizzle(pg, { schema });
  await migrate(d, { migrationsFolder: MIGRATIONS_DIR });
  db = d;
});

test("the same flaw is one finding, also under another name; only real extras are added", () => {
  const m = merged(
    [report("web", digest(1), [["CVE-1", "openssl", "3.1"], ["CVE-2", "zlib"], ["GHSA-3", "chi"], ["CVE-4", "only-trivy"]])],
    result([[digest(1), [
      g("CVE-1", "openssl", "3.1"),
      g("CVE-2", "zlib", "1.4"), // Trivy knows no fix yet
      g("CVE-3", "chi", "", { aliases: ["GHSA-3"] }), // another name
      g("CVE-5", "openssl", "3.1"), // another flaw, the update is listed already
      g("CVE-6", "nginx", "1.30", { type: "rpm" }), // new
      g("CVE-7", "nginx"), // new, without a fix
    ]]]),
  );
  assert.deepEqual(m.by(), {
    "CVE-1 openssl": ["both", "3.1"],
    "CVE-2 zlib": ["both", "1.4"],
    "GHSA-3 chi": ["both", ""],
    "CVE-4 only-trivy": ["trivy", ""],
    "CVE-6 nginx": ["grype", "1.30"],
  });
  assert.deepEqual(m.stats, { both: 3, added: 1, fixAdded: 1, sameUpdate: 1, withoutFix: 1, imagesNotChecked: 0 });
  const f = [...m.snap.findings.values()].find((x) => x.vulnId === "CVE-6")!;
  assert.deepEqual([f.sightings[0]!.workloadName, f.sightings[0]!.installedVersion, [...f.imageTags]], ["web", "1.0-1", ["ghcr.io/acme/web:1"]]);
});

test("a workload with its own ignore rules gets its own result", () => {
  const two = [report("web", digest(1), []), report("big", digest(1), [])];
  const m = merged(two, result([[digest(1), [], ["demo/big"]], [digest(1), [g("CVE-1", "x", "2")], ["demo/web"]]]));
  assert.deepEqual([...m.snap.findings.values()].flatMap((f) => f.sightings.map((s) => s.workloadName)), ["web"]);
});

test("without a result, or for an image Grype has not seen, nothing is said or closed", async () => {
  const run = async (reports: VulnerabilityReport[], r: GrypeResult | null, min: number) => {
    const m = merged(reports, r);
    await applySnapshot(db, m.snap, { now: new Date(NOW.getTime() + min * 60_000), imagesWithUpdate: new Set(), unseenByGrype: m.unseen });
    return Object.fromEntries((await db.select().from(findings)).map((f) => [f.vulnId, `${f.status} ${f.scanners}`]));
  };
  const first = result([[digest(1), [g("CVE-1", "openssl", "2"), g("CVE-9", "nginx", "2")]]]);
  const trivy: V[] = [["CVE-1", "openssl", "2"]];
  assert.deepEqual(await run([report("web", digest(1), trivy)], null, 0), { "CVE-1": "open trivy" });
  assert.deepEqual(await run([report("web", digest(1), trivy)], first, 10), { "CVE-1": "open both", "CVE-9": "open grype" });
  // The result is gone, or Trivy's report is for a newer image.
  assert.deepEqual(await run([report("web", digest(1), trivy)], null, 20), { "CVE-1": "open both", "CVE-9": "open grype" });
  assert.deepEqual(await run([report("web", digest(2), trivy)], first, 30), { "CVE-1": "open both", "CVE-9": "open grype" });
  // Grype has checked the new image: fixed there.
  assert.deepEqual(await run([report("web", digest(2), trivy)], result([[digest(2), []]]), 40), { "CVE-1": "open trivy", "CVE-9": "resolved grype" });
});

test("a broken or much smaller result is refused, and the last one stays", async () => {
  const good = result([1, 2, 3].map((n) => [digest(n), [g("CVE-1", "x", "2")]] as [string, GrypeFlaw[]]));
  await saveGrype(db, parseGrype(JSON.parse(JSON.stringify(good))), NOW);
  assert.deepEqual((await savedGrype(db))!.data, good);
  await assert.rejects(saveGrype(db, result([[digest(1), []]]), NOW), /only 1 images/);
  for (const bad of [null, [], {}, { ...good, images: [] }, { ...good, databaseBuilt: "x" }, { ...good, images: [{ digest: "x", workloads: [], found: [] }] }, { ...good, images: [{ ...good.images[0], found: [{ id: "CVE-1" }] }] }])
    assert.throws(() => parseGrype(bad), /not a Grype result/);
  const odd = parseGrype(result([[digest(1), [g("CVE-1", "x", "2", { link: "javascript:alert(1)" })]]]));
  assert.equal(odd.images[0]!.found[0]!.link, "");
  const f = await freshness(pg as unknown as Pool);
  assert.deepEqual([f.grype!.database, f.grype!.images, f.grype!.at], [NOW.toISOString(), 3, NOW.toISOString()]);
});
