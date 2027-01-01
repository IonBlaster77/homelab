// The start page: status, what needs a look, and the settings file (pure).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { buildHome, QUERIES, versionOf, type Inputs } from "../src/api/home.ts";
import type { OpenFinding } from "../src/api/security.ts";
import { loadStartPage, parseStartPage, type AppEntry, type StartPage } from "../src/api/start-page.ts";
import type { Sample } from "../src/collector/prom.ts";
import { headline, logsUrl, searchAll, timeOf } from "../web/src/lib/home.ts";

const now = new Date("2027-01-01T15:10:00Z");
const s = (value: number, metric: Record<string, string> = {}): Sample => ({ metric, value: [0, String(value)] });
const app = (o: Partial<AppEntry> = {}): AppEntry => ({ name: "Radarr", about: "Films", group: "Media", icon: "radarr.png", url: "https://radarr.example", workload: "media/Deployment/radarr", ...o });
const page = (apps: AppEntry[], o: Partial<StartPage> = {}): StartPage => ({ favourites: [], groups: ["Media"], apps, alerts: {}, ...o });
const deploy = (namespace: string, deployment: string, want: number, ready: number) => [
  s(want, { __name__: "kube_deployment_spec_replicas", namespace, deployment }),
  s(ready, { __name__: "kube_deployment_status_replicas_ready", namespace, deployment }),
];
const db = { namespace: "media", cluster: "radarr-db" };
const finding = (o: Partial<OpenFinding>) => ({ priority: "P4", group: "none", kev: false, overdueDays: null, workloads: ["media/Deployment/radarr"], ...o }) as OpenFinding;

/** A lab where everything is fine. */
const inputs = (o: Partial<Inputs> = {}): Inputs => ({
  page: page([app()]),
  pageError: null,
  checks: new Map(),
  findings: [],
  exposure: new Map(),
  trivyDatabase: "2027-01-01T05:00:00Z",
  collector: "2027-01-01T15:00:00Z",
  ...o,
  prom: {
    workloads: [...deploy("media", "radarr", 1, 1), ...deploy("redis", "redis", 2, 2)],
    images: [s(1, { namespace: "media", pod: "radarr-abc-1", container: "radarr", image_spec: "ghcr.io/x/radarr:7.1.2.11103-ls333-patched.20270101@sha256:aa" })],
    nodes: [s(1, { node: "talos1" }), s(1, { node: "talos2" })],
    nodeInfo: [s(1, { node: "talos1", internal_ip: "10.0.0.1", kubelet_version: "v1.36.8" }), s(1, { node: "talos2", internal_ip: "10.0.0.2", kubelet_version: "v1.36.8" })],
    controlPlanes: [s(1, { node: "talos1" })],
    cpu: [s(12.4, { instance: "10.0.0.1:9100" })],
    memory: [],
    temperature: [],
    disk: [s(61.2, { node: "talos1" })],
    volumes: [s(3, { state: "healthy" })],
    databasesSeen: [s(2, db)],
    databasesUp: [s(1, db)],
    backups: [s(now.getTime() / 1000 - 5 * 3600, db)],
    probes: [s(1, { target: "adguard-dns" })],
    renewals: [s(59.4, { item: "token" })],
    alerts: [],
    ...o.prom,
  },
});
const titles = (i: Inputs) => buildHome(i, now).attention.map((a) => a.title);

describe("buildHome", () => {
  test("a healthy lab: nothing needs a look", () => {
    const h = buildHome(inputs(), now);
    assert.deepEqual(h.attention, []);
    assert.equal(headline(h), "All good");
    assert.deepEqual(h.health.map((x) => x.level), ["ok", "ok", "ok", "ok", "ok"]);
    assert.deepEqual([h.apps[0]!.status, h.apps[0]!.statusText, h.apps[0]!.version], ["ok", "1 of 1 copy running", "7.1.2.11103"]);
    assert.deepEqual(h.background, [{ name: "redis", namespace: "redis", want: 2, ready: 2 }]);
    assert.deepEqual(h.nodes[0], { name: "talos1", ready: true, controlPlane: true, cpu: 12, memory: null, disk: 61, temperature: null });
  });

  test("missing data is never shown as healthy", () => {
    const h = buildHome({ ...inputs(), prom: {}, findings: undefined }, now);
    assert.deepEqual(h.attention.map((a) => a.title), ["Prometheus is not answering", "Atlas can't read its database"]);
    assert.equal(h.apps[0]!.status, "unknown");
    assert.ok(h.health.every((x) => x.level === "unknown"));
    assert.equal(h.security, null);
    assert.deepEqual(titles(inputs({ prom: { volumes: undefined } })), ["Some live numbers are missing"]);
  });

  test("down, parked, turned off and gone are told apart", () => {
    const w = (want: number, ready: number) => ({ prom: { workloads: deploy("media", "radarr", want, ready) } });
    assert.deepEqual(titles(inputs(w(1, 0))), ["Radarr is not running"]);
    assert.deepEqual(titles(inputs(w(0, 0))), ["Radarr is not running"]);
    const parked = inputs({ ...w(0, 0), page: page([app({ parked: "On purpose." })]) });
    assert.deepEqual([titles(parked), buildHome(parked, now).apps[0]!.status], [[], "parked"]);
    assert.deepEqual(titles(inputs({ prom: { workloads: deploy("media", "other", 1, 1) } })), ["Radarr can't be found"]);
    // One of two copies still serves.
    assert.equal(buildHome(inputs(w(2, 1)), now).apps[0]!.status, "ok");
  });

  test("things outside the cluster: up, down, and no answer from Prometheus", () => {
    const nas = app({ name: "NAS", workload: undefined, check: "x" });
    const status = (rows?: Sample[]) => buildHome(inputs({ page: page([nas]), checks: new Map(rows ? [["NAS", rows]] : []) }), now).apps[0]!.status;
    assert.deepEqual([status([s(1)]), status([s(0)]), status([]), status()], ["ok", "down", "unknown", "unknown"]);
  });

  test("a database that vanished or missed its backup", () => {
    assert.deepEqual(titles(inputs({ prom: { databasesUp: [] } })), ["0 of 1 databases healthy"]);
    assert.deepEqual(titles(inputs({ prom: { backups: [s(now.getTime() / 1000 - 31 * 3600, db)] } })), ["1 database not backed up in time"]);
    assert.deepEqual(titles(inputs({ prom: { backups: [s(now.getTime() / 1000, { ...db, cluster: "x" })] } })), ["1 database not backed up in time"]);
  });

  test("alerts: one line each, in our words or their own, worst first", () => {
    const fire = (alertname: string, severity: string, instance = "") => s(1, { alertname, severity, instance });
    const i = inputs({
      page: page([app()], { alerts: { Frag: { title: "etcd needs a tidy-up on {nodes}", text: "Not urgent." } } }),
      prom: { alerts: [fire("Frag", "warning", "10.0.0.2:2381"), fire("Frag", "warning", "10.0.0.1:2381"), fire("Boom", "critical")] },
      alertTexts: [{ state: "firing", labels: { alertname: "Boom" }, annotations: { summary: "It broke", description: "Badly.", runbook_url: "javascript:alert(1)" } }],
    });
    assert.deepEqual(buildHome(i, now).attention, [
      { level: "bad", title: "It broke", text: "Badly.", link: null },
      { level: "warn", title: "etcd needs a tidy-up on talos1 and talos2", text: "Not urgent.", link: null },
    ]);
  });

  test("flaws: counts per app, exploited, overdue, old data, renewals", () => {
    const i = inputs({
      findings: [finding({ priority: "P1", kev: true, group: "update", overdueDays: 2 }), finding({ priority: "P2" }), finding({ workloads: ["a/Deployment/b"], overdueDays: -3, group: "rebuild" })],
      exposure: new Map([["media/Deployment/radarr", "internet"]]),
      trivyDatabase: "2026-12-31T07:08:00Z",
      prom: { renewals: [s(3.9, { item: "token" })] },
    });
    const h = buildHome(i, now);
    assert.deepEqual(h.apps[0]!.findings, { open: 2, p1p2: 2, fix: 1 });
    assert.equal(h.apps[0]!.homeOnly, false);
    assert.deepEqual(h.security, { kev: 1, p2: 1, overdue: 1, fix: 2, update: 1, rebuild: 1, waiting: 0 });
    assert.deepEqual(h.attention.map((a) => a.title), ["1 finding known to be exploited", "token expires in 3 days", "1 finding past the target time", "The list of known flaws is 32 hours old"]);
  });
});

test("versionOf", () => {
  assert.equal(versionOf("ghcr.io/x/adguardhome:v1.0.3-patched.20261222@sha256:a"), "1.0.3");
  assert.equal(versionOf("ghcr.io/x/qbittorrent:5.3.2_v2.1.3-ls498"), "5.3.2");
  assert.equal(versionOf("reg:5000/x/element-web@sha256:a"), null);
  assert.equal(versionOf(undefined), null);
});

describe("settings file", () => {
  const bad = (o: object, top: object = {}) => () => parseStartPage(JSON.stringify({ ...page([app()]), apps: [{ ...app(), ...o }], ...top }));
  test("one mistake rejects it, naming the app", () => {
    assert.throws(bad({ url: "javascript:alert(1)" }), /"Radarr": url/);
    assert.throws(bad({ icon: "../x.png" }), /bad icon/);
    assert.throws(bad({ group: "Nope" }), /unknown group/);
    assert.throws(bad({ workload: "radarr" }), /namespace\/Kind\/name/);
    assert.throws(bad({ check: "up" }), /not both/);
    assert.throws(bad({ parkd: "x" }), /unknown setting parkd/);
    assert.throws(bad({}, { favourites: ["Nope"] }), /favourite "Nope"/);
    assert.match(loadStartPage("/does/not/exist.json").error!, /ENOENT/);
  });

  const yaml = readFileSync(new URL("../../../kubernetes/apps/ops/atlas/configmap-start-page.yaml", import.meta.url), "utf8");
  const shipped = parseStartPage(yaml.slice(yaml.indexOf("start-page.json: |") + "start-page.json: |".length));
  test("the one in the repo is valid and its icons exist", () => {
    assert.ok(shipped.apps.length > 30 && shipped.favourites.length === 8);
    const source = readFileSync(new URL("../web/src/components/AppIcon.tsx", import.meta.url), "utf8");
    for (const { icon } of shipped.apps) {
      if (icon.startsWith("lucide:")) assert.match(source, new RegExp(`\\b"?${icon.slice(7)}"?: [A-Z]`), icon);
      else assert.ok(existsSync(new URL(`../web/public/icons/${icon}`, import.meta.url)), icon);
    }
  });

  test("the network policy allows exactly the requests made", () => {
    const np = readFileSync(new URL("../../../kubernetes/apps/ops/atlas/networkpolicy.yaml", import.meta.url), "utf8");
    const rule = new RegExp(`^${np.match(/path: '(\/api\/v1\/query.*)'/)![1]}$`);
    for (const q of [...Object.values(QUERIES), ...shipped.apps.flatMap((a) => a.check ?? [])]) assert.match(`/api/v1/query?${new URLSearchParams({ query: q })}`, rule);
    assert.doesNotMatch("/api/v1/query_range?query=up", rule);
  });
});

test("search and links", () => {
  const h = buildHome(inputs({ page: page([app({ name: "SearXNG", about: "Web" }), app({ name: "Arr Dashboard" }), app({ name: "Radarr" })], { favourites: ["Radarr"] }) }), now);
  assert.deepEqual(searchAll("", h, []).apps.map((a) => a.name), ["Radarr"]);
  assert.deepEqual(searchAll("ar", h, [{ label: "Hardware" }]).apps.map((a) => a.name), ["Arr Dashboard", "SearXNG", "Radarr"]);
  assert.deepEqual(searchAll("talos2", h, []).nodes.map((n) => n.name), ["talos2"]);
  assert.match(decodeURIComponent(logsUrl("media/Deployment/radarr")), /namespace=\\"media\\"/);
  assert.equal(timeOf("2027-01-01T15:11:00Z"), "1:41am");
});
