// A missing report is not a fixed flaw (src/collector/waiting.ts), and the
// ages shown beside the results. Same in-process Postgres as collector.test.ts.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Pool } from "pg";
import { freshness } from "../src/api/security.ts";
import { applySnapshot, type DB } from "../src/collector/apply.ts";
import type { MetadataOnly, ReplicaSet, VulnerabilityReport } from "../src/collector/k8s.ts";
import { buildSnapshot } from "../src/collector/snapshot.ts";
import { parseVersion } from "../src/collector/trivy-db.ts";
import { awaitingScan, runningWorkloads } from "../src/collector/waiting.ts";
import { MIGRATIONS_DIR } from "../src/db/client.ts";
import * as schema from "../src/db/schema.ts";
import { collectorRuns, findingEvents, findings, findingSightings } from "../src/db/schema.ts";

const at = (minutes: number) => new Date(Date.UTC(2027, 0, 1, 0, minutes));
const meta = (name: string, owner?: [string, string]): MetadataOnly => ({
  metadata: { name, namespace: "demo", ...(owner ? { ownerReferences: [{ kind: owner[0], name: owner[1], controller: true }] } : {}) },
});
const rs = (name: string, replicas: number, deployment = "web"): ReplicaSet => ({ ...meta(name, ["Deployment", deployment]), spec: { replicas } });
const report = (kind: string, name: string, container: string, repo: string, cves: string[], scanned = at(0)): VulnerabilityReport => ({
  metadata: {
    name: `${kind}-${name}-${container}`.toLowerCase(),
    namespace: "demo",
    labels: {
      "trivy-operator.resource.kind": kind,
      "trivy-operator.resource.name": name,
      "trivy-operator.resource.namespace": "demo",
      "trivy-operator.container.name": container,
    },
  },
  report: {
    registry: { server: "ghcr.io" },
    artifact: { repository: repo, tag: "1", digest: `sha256:${repo}` },
    updateTimestamp: scanned.toISOString(),
    vulnerabilities: cves.map((c) => ({ vulnerabilityID: c, resource: "openssl", installedVersion: "1", severity: "HIGH" })),
  },
});

let pg: PGlite;
let db: DB;
let since: Map<string, number>;
beforeEach(async () => {
  pg = new PGlite();
  const d = drizzle(pg, { schema });
  await migrate(d, { migrationsFolder: MIGRATIONS_DIR });
  db = d;
  since = new Map();
});

interface World {
  reports: VulnerabilityReport[];
  rs?: ReplicaSet[];
  pods?: MetadataOnly[];
  jobs?: MetadataOnly[];
  cronJobs?: MetadataOnly[];
}
// A second, always-present app keeps the report count above the "far fewer
// reports" guard, which would otherwise hide what's tested here.
const other = [1, 2, 3].map((i) => report("DaemonSet", `agent${i}`, "agent", `acme/agent${i}`, []));
const run = (m: number, w: World) => {
  const snap = buildSnapshot([...other, ...w.reports], w.rs ?? []);
  return applySnapshot(db, snap, {
    now: at(m),
    imagesWithUpdate: new Set(),
    previousReportCount: 4,
    awaitingScan: awaitingScan(runningWorkloads(w.pods ?? [], w.rs ?? [], w.jobs ?? [], w.cronJobs ?? []), snap, since, at(m)),
  });
};
const status = async (cve: string) => {
  const [f] = await db.select().from(findings).where(eq(findings.vulnId, cve));
  return f!.status === "open" ? "open" : f!.resolution;
};
const events = async () => (await db.select().from(findingEvents)).map((e) => e.type).filter((t) => t === "resolved" || t === "reopened");

describe("a report missing between two scans", () => {
  test("the daily rescan of a Deployment closes nothing", async () => {
    const web = report("ReplicaSet", "web-1", "app", "acme/web", ["CVE-1"]);
    await run(0, { reports: [web], rs: [rs("web-1", 1)] });
    const gap = await run(10, { reports: [], rs: [rs("web-1", 1)] });
    assert.equal(gap.keptForScan, 1);
    assert.equal(gap.workloadsAwaitingScan, 1);
    assert.equal(gap.resolved, 0);
    assert.equal(gap.sightingsDeactivated, 0);
    const back = await run(20, { reports: [web], rs: [rs("web-1", 1)] });
    assert.equal(back.reopened, 0);
    assert.equal(back.workloadsAwaitingScan, 0);
    assert.deepEqual(await events(), []);
  });

  test("the scan then finds it fixed: closed as patched", async () => {
    await run(0, { reports: [report("ReplicaSet", "web-1", "app", "acme/web", ["CVE-1"])], rs: [rs("web-1", 1)] });
    // Updated: the old version is at 0, the new one isn't scanned yet.
    const next = [rs("web-1", 0), rs("web-2", 1)];
    await run(10, { reports: [], rs: next });
    assert.equal(await status("CVE-1"), "open");
    await run(20, { reports: [report("ReplicaSet", "web-2", "app", "acme/web", [])], rs: next });
    assert.equal(await status("CVE-1"), "patched");
  });

  test("the app is gone: closed as removed, at once", async () => {
    await run(0, { reports: [report("ReplicaSet", "web-1", "app", "acme/web", ["CVE-1"])], rs: [rs("web-1", 1)] });
    await run(10, { reports: [], rs: [rs("web-1", 0)] });
    assert.equal(await status("CVE-1"), "removed");
    const [s] = await db.select().from(findingSightings);
    assert.equal(s!.active, false);
  });

  test("every other kind of workload is recognised while it exists", async () => {
    const kinds: [string, string, Partial<World>][] = [
      ["StatefulSet", "cache", { pods: [meta("cache-0", ["StatefulSet", "cache"])] }],
      ["DaemonSet", "node", { pods: [meta("node-x", ["DaemonSet", "node"])] }],
      ["Pod", "web-db-1", { pods: [meta("web-db-1", ["Cluster", "web-db"])] }],
      ["Pod", "kube-apiserver-t1", { pods: [meta("kube-apiserver-t1", ["Node", "t1"])] }],
      ["CronJob", "digest", { cronJobs: [meta("digest")] }],
      ["Job", "migrate", { jobs: [meta("migrate")] }],
    ];
    await run(0, { reports: kinds.map(([k, n], i) => report(k, n, "c", `acme/k${i}`, [`CVE-${i}`])) });
    const all = kinds.reduce<World>(
      (w, [, , x]) => ({ ...w, pods: [...w.pods!, ...(x.pods ?? [])], jobs: [...w.jobs!, ...(x.jobs ?? [])], cronJobs: [...w.cronJobs!, ...(x.cronJobs ?? [])] }),
      { reports: [], pods: [], jobs: [], cronJobs: [] },
    );
    assert.equal((await run(10, all)).keptForScan, kinds.length);
    assert.equal((await run(20, { reports: [] })).resolved, kinds.length);
  });

  test("one container without a report: waits two hours, then it counts as removed", async () => {
    const world = (withHelper: boolean) => ({
      reports: [report("StatefulSet", "app", "main", "acme/main", ["CVE-1"]), ...(withHelper ? [report("StatefulSet", "app", "helper", "acme/helper", ["CVE-2"])] : [])],
      pods: [meta("app-0", ["StatefulSet", "app"])],
    });
    await run(0, world(true));
    assert.equal((await run(10, world(false))).keptForScan, 1);
    assert.equal((await run(120, world(false))).keptForScan, 1);
    // Back in between: the next gap starts a new wait.
    await run(125, world(true));
    assert.equal((await run(140, world(false))).keptForScan, 1);
    assert.equal(await status("CVE-2"), "open");
    await run(261, world(false));
    assert.equal(await status("CVE-2"), "removed");
    assert.equal(await status("CVE-1"), "open");
  });
});

describe("ages", () => {
  test("the oldest scan leaves out versions that no longer run", () => {
    const s = buildSnapshot(
      [
        report("ReplicaSet", "web-old", "app", "acme/web", [], at(-900)),
        report("ReplicaSet", "web-1", "app", "acme/web", [], at(-60)),
        report("DaemonSet", "node", "n", "acme/node", [], at(-300)),
      ],
      [rs("web-old", 0), rs("web-1", 1)],
    );
    assert.deepEqual(s.oldestScan, { at: at(-300).toISOString(), image: "ghcr.io/acme/node:1" });
  });

  test("reads the Trivy server's dates, and refuses an answer without one", () => {
    const v = { Version: "0.77.0", VulnerabilityDB: { Version: 2, UpdatedAt: "2026-12-31T07:08:14.143578721Z", DownloadedAt: "2027-01-01T09:26:00.687186695Z" } };
    assert.deepEqual(parseVersion(v), { updatedAt: "2026-12-31T07:08:14.143Z", downloadedAt: "2027-01-01T09:26:00.687Z" });
    for (const bad of [null, {}, { VulnerabilityDB: {} }, { VulnerabilityDB: { UpdatedAt: "0001-01-01T00:00:00Z" } }]) assert.throws(() => parseVersion(bad));
  });

  test("the API keeps the last known database date when a later run got none", async () => {
    const pool = { query: (q: string) => pg.query(q) } as unknown as Pool;
    assert.equal((await freshness(pool)).database, null);
    const run = (m: number, stats: Record<string, unknown>) => db.insert(collectorRuns).values({ startedAt: at(m), finishedAt: at(m), ok: true, stats });
    await run(0, { trivyDb: { updatedAt: at(-60).toISOString(), downloadedAt: at(-5).toISOString() }, oldestScan: { at: at(-100).toISOString(), image: "a" } });
    await run(10, { trivyDb: { error: "timeout" }, oldestScan: { at: at(-90).toISOString(), image: "b" } });
    const f = await freshness(pool);
    assert.equal(f.database, at(-60).toISOString());
    assert.equal(f.databaseFetched, at(-5).toISOString());
    assert.equal(f.oldestScanImage, "b");
    assert.equal(f.collector, at(10).toISOString());
  });
});
