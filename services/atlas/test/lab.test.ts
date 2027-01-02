// The Hardware, Network and Data pages' rules (pure), and the saved history.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { DB } from "../src/collector/apply.ts";
import { savedHistory } from "../src/api/lab.ts";
import { collectHistory, LINES, readHistory, toLines, type History, type Point } from "../src/collector/history.ts";
import type { Sample } from "../src/collector/prom.ts";
import { buildData, DATA_QUERIES, volumeName, type DataRows } from "../src/api/data.ts";
import { buildHardware, diskName, fitted, HARDWARE_QUERIES, monthsLeft, usualDay, type HardwareRows } from "../src/api/hardware.ts";
import { buildNetwork, NETWORK_QUERIES, placeOf, type NetworkRows } from "../src/api/network.ts";
import { parseStartPage, type AppEntry } from "../src/api/start-page.ts";
import type { Data, Hardware, Network } from "../web/src/lib/api.ts";
import { leftText, searchLab, when } from "../web/src/lib/lab.ts";

const NOW = new Date("2027-01-02T06:00:00Z");
const NOW_S = NOW.getTime() / 1000;
const s = (v: number, metric: Record<string, string> = {}): Sample => ({ metric, value: [0, String(v)] });
/** Every query answered, with nothing, unless given. */
const all = <Q extends object>(queries: Q, rows: object) => ({ ...Object.fromEntries(Object.keys(queries).map((k) => [k, []])), ...rows });
const device = (o: Partial<AppEntry>): AppEntry => ({ name: "Router", about: "MikroTik CCR1", group: "Devices", icon: "mikrotik.png", url: "http://router", check: "x", ...o });

test("disk pace: a usual day, so one big move doesn't raise a false alarm", () => {
  const line = (days: number[]): Point[] => days.reduce<Point[]>((a, d) => [...a, [a.length * 86_400, a.at(-1)![1] + d]], [[0, 1000]]);
  assert.equal(usualDay(line([50, 60, 900, 55, 65, 52, 58])), 58);
  // Only the last seven days count.
  assert.equal(usualDay(line([900, 900, 900, 900, 10, 10, 10, 10, 10, 10, 10])), 10);
  assert.equal(usualDay(line([50, 60])), null);
  // 50% used by 100,000 GB: another 100,000 GB, at 100 GB a day.
  assert.equal(monthsLeft(50, 100_000, 100), 33);
  assert.equal(monthsLeft(0, 100, 10), null);
  assert.equal(monthsLeft(50, 100, null), null);
  assert.equal(leftText(17), "About 17 months left");
  assert.equal(leftText(30), "About 3 years left");
});

test("names: disks by maker, memory as fitted, access points by place, volumes by app", () => {
  assert.equal(diskName("ABC256 TOSHIBA"), "Toshiba ABC256");
  assert.equal(diskName("Samsung_SSD_1_250GB"), "Samsung SSD 1 250GB");
  assert.equal(diskName(undefined), "Unknown disk");
  assert.equal(fitted(23.3 * 2 ** 30), 24);
  assert.equal(placeOf("U6-Lite-Office", {}), "Office");
  assert.equal(placeOf("U6 Lite", {}), "U6 Lite");
  assert.equal(placeOf("U6 Lite", { "U6 Lite": "Shed" }), "Shed");
  const apps = [device({ name: "Sonarr", workload: "media/Deployment/sonarr", check: undefined })];
  assert.equal(volumeName("media", "sonarr-db-1", apps), "Sonarr database");
  assert.equal(volumeName("media", "sonarr-config", apps), "Sonarr");
  assert.equal(volumeName("monitoring", "prometheus-x-db-prometheus-x-0", apps), "Prometheus (metrics) 1");
  assert.equal(volumeName("x", "some-thing-data", apps), "Some thing");
});

const hardwareRows = (o: HardwareRows = {}) =>
  all(HARDWARE_QUERIES, {
    nodes: [s(1, { node: "n1" })],
    nodeInfo: [s(1, { node: "n1", internal_ip: "1.1.1.1" })],
    cpu: [s(40, { instance: "1.1.1.1:9100" })],
    diskSize: [s(200, { node: "n1", disk: "a" }), s(100, { node: "n1", disk: "b" })],
    diskUsed: [s(50, { node: "n1", disk: "a" })],
    diskFacts: [s(65, { node: "n1", disk: "a", attribute: "PercentageUsed" }), s(0, { node: "n1", disk: "b", attribute: "Reallocated_Sector_Ct" })],
    diskModels: [s(1, { instance: "1.1.1.1:9100", device: "nvme0n1", model: "ABC TOSHIBA" })],
    rosInfo: [s(1, { device: "router", model: "CCR1-2S", installed: "7.1" })],
    rosPower: [s(0, { device: "router", psu: "psu1" }), s(1, { device: "router", psu: "psu2" })],
    rosPowerMonth: [s(0, { device: "router", psu: "psu1" }), s(1, { device: "router", psu: "psu2" })],
    ...o,
  }) as HardwareRows;
const hardware = (rows = hardwareRows(), checks = new Map([["Router", [s(1)]]]), history: History = {}) => buildHardware({ rows, devices: [device({}), device({ name: "Plain switch", about: "Other" })], checks, history: { data: history, at: NOW.toISOString() } }, NOW);

test("hardware: wear, power supplies and devices that share nothing", () => {
  const written: Point[] = [0, 1, 2, 3, 4].map((d) => [d * 86_400, 65_000 + d * 100]);
  const h = hardware(undefined, undefined, { written: { "n1 a": written }, cpu: { "1.1.1.1": [[1, 40]] } });
  assert.equal(h.headline, "All 1 servers are ready");
  assert.deepEqual(h.servers[0]!.lines.cpu, [[1, 40]]);
  const [fast, other] = h.disks;
  assert.deepEqual([fast!.id, fast!.kind, fast!.model, fast!.full, fast!.used, fast!.perDay, fast!.monthsLeft], ["n1-fast", "Fast disk", "Toshiba ABC", 25, 65, 100, 12]);
  assert.deepEqual([other!.id, other!.used, other!.model], ["n1-disk", null, "Unknown disk"]);
  // Twelve months left: a plan, not an alarm. An unused socket isn't news either.
  assert.deepEqual(h.notices.map((n) => [n.tone, n.kind]), [["off", "disk"], ["off", "power"]]);
  assert.equal(h.gear[0]!.text, "1 of 2 power supplies");
  // No check result: never shown as working.
  assert.deepEqual([h.gear[1]!.tone, h.gear[1]!.text], ["off", "No numbers from Prometheus"]);
  assert.equal(h.summary, "");
});

test("hardware: a server down, a failing disk and a lost supply are not quiet", () => {
  const h = hardware(hardwareRows({ nodes: [s(0, { node: "n1" })], diskHealth: [s(0, { node: "n1", disk: "b" })], rosPowerMonth: [s(1, { device: "router", psu: "psu1" })] }), new Map([["Router", [s(1)]]]));
  assert.equal(h.headline, "1 of 1 server is not ready");
  assert.deepEqual(h.notices.map((n) => [n.tone, n.kind]), [["bad", "down"], ["bad", "disk"], ["warn", "power"]]);
  const silent = hardware(undefined, new Map([["Router", [s(0)]]]));
  assert.ok(silent.notices.some((n) => n.tone === "bad" && n.title === "Router is not answering"));
});

test("nothing from Prometheus: each page says so and claims nothing", () => {
  const h = buildHardware({ rows: {}, devices: [], checks: new Map(), history: null }, NOW);
  const n = buildNetwork({ rows: {}, apps: [], names: {}, history: null }, NOW);
  const d = buildData({ rows: {}, apps: [] }, NOW);
  for (const p of [h, n, d]) {
    assert.equal(p.notices[0]!.title, "Prometheus is not answering");
    assert.equal(p.summary, "");
  }
  assert.deepEqual([h.headline, n.headline, d.headline], ["No numbers about the servers", "Part of the network can't be checked", "No numbers about the databases"]);
  assert.ok(n.services.every((x) => x.tone === "off"));
  assert.ok(d.backups.every((b) => b.tone === "off"));
});

const PROBES = ["adguard-dns", "kea-ctrl-agent", "cilium-gateway", "nas-nfs", "network-switches"];
const networkRows = (o: NetworkRows = {}) =>
  all(NETWORK_QUERIES, {
    internetUp: [s(1)],
    probes: PROBES.map((target) => s(1, { target })),
    probesWeek: [s(0.99995, { target: "adguard-dns" })],
    controller: [s(1)],
    wifi: [s(1, { name: "U6-Lite-Office" }), s(1, { name: "U6 Lite" })],
    wifiHour: [s(60, { name: "U6-Lite-Office" }), s(0, { name: "U6 Lite" })],
    wifiDay: [s(0, { name: "U6 Lite" })],
    wifiWeek: [s(9, { name: "U6 Lite" })],
    clients: [s(-60, { ap_name: "U6-Lite-Office", name: "aa:bb:cc:dd:ee:ff", oui: "Acme Inc." })],
    networks: [s(5e9, { interface: "VLAN-10-Management " }), s(3e7, { interface: "VLAN-30-IoT" })],
    ...o,
  }) as NetworkRows;
const network = (rows = networkRows(), o = {}) => buildNetwork({ rows, apps: [device({ name: "Atlas", workload: "atlas/Deployment/atlas-web", check: undefined })], names: { "U6 Lite": "Shed" }, history: null, ...o }, NOW);

test("network: a lost access point shows, with how long at least", () => {
  const n = network();
  assert.equal(n.headline, "1 access point is offline");
  assert.deepEqual(n.wifi.map((a) => [a.name, a.online, a.gone]), [["Office", true, null], ["Shed", false, "at least a day"]]);
  assert.equal(n.wifi[0]!.clients[0]!.name, "Unnamed Acme device");
  assert.deepEqual(n.networks.map((v) => [v.name, v.id, v.quiet]), [["Management", 10, false], ["IoT", 30, true]]);
  // A short outage never rounds up to 100%.
  assert.equal(n.services[0]!.week, 99.9);
  // The controller being away is not the same as the access points being away.
  const away = network(networkRows({ controller: [s(0)] }));
  assert.ok(away.wifi.every((a) => a.online === null));
  assert.equal(away.notices[0]!.title, "The Wi-Fi controller is not answering");
});

test("network: internet down leads; public apps are grouped by app", () => {
  const n = network(networkRows({ internetUp: [s(0)] }), { exposed: [{ workload: "atlas/Deployment/atlas-web", hosts: ["b"] }, { workload: "x/Deployment/new-thing", hosts: ["c"] }] });
  assert.equal(n.headline, "Part of the network is down");
  assert.equal(n.summary, "");
  assert.deepEqual(n.exposed!.map((e) => [e.name, e.hosts]), [["Atlas", ["b"]], ["New thing", ["c"]]]);
});

const db = (cluster: string, hoursOld = 5) => ({ m: { namespace: "media", cluster }, hoursOld });
const dataRows = (dbs: ReturnType<typeof db>[], o: DataRows = {}) =>
  all(DATA_QUERIES, {
    seen: dbs.map((d) => s(1, d.m)),
    up: dbs.map((d) => s(1, d.m)),
    copies: dbs.map((d) => s(2, d.m)),
    backup: dbs.map((d) => s(NOW_S - d.hoursOld * 3600, d.m)),
    leads: dbs.map((d) => s(0, { namespace: "media", pod: `${d.m.cluster}-2` })),
    places: dbs.map((d) => s(1, { namespace: "media", pod: `${d.m.cluster}-2`, node: "n1" })),
    nodes: [s(1, { node: "n1" }), s(1, { node: "n2" })],
    jobs: [s(NOW_S - 3600, { cronjob: "hourly-backup" }), s(NOW_S - 9 * 3600, { cronjob: "etcd-backup" })],
    ...o,
  }) as DataRows;

test("data: late backups, a stopped backup job and crowded leaders", () => {
  const fine = buildData({ rows: dataRows([db("sonarr-db")]), apps: [] }, NOW);
  assert.equal(fine.headline, "All 1 databases are healthy");
  assert.equal(fine.databases[0]!.node, "n1");
  assert.deepEqual(fine.backups.map((b) => b.tone), ["ok", "ok", "warn"]);
  const late = buildData({ rows: dataRows([db("a-db"), db("b-db", 40), db("c-db"), db("d-db")]), apps: [] }, NOW);
  assert.equal(late.notices[0]!.title, "1 database not backed up in time");
  assert.equal(late.databases[0]!.name, "B");
  // Four on one of two servers is two above an even spread.
  assert.ok(late.notices.some((n) => n.kind === "spread"));
  assert.ok(!fine.notices.some((n) => n.kind === "spread"));
});

test("data: a database that vanished still counts, and full volumes show", () => {
  const d = buildData({ rows: dataRows([db("a-db"), db("b-db")], { up: [s(1, db("a-db").m)], full: [s(91.2, { namespace: "x", persistentvolumeclaim: "rustfs-data" })], health: [s(1, { pvc_namespace: "x", pvc: "p", state: "degraded" })], state: [s(1, { state: "attached" })] }), apps: [] }, NOW);
  assert.equal(d.headline, "1 of 2 databases is not healthy");
  assert.deepEqual(d.notices.map((n) => n.kind).slice(0, 3), ["database", "volume", "full"]);
  assert.equal(d.stores.rustfs, 91);
});

test("history: one line that fails keeps its last copy; all failing throws", async () => {
  assert.deepEqual(toLines([{ metric: { instance: "1.1.1.1:9100" }, values: [[1, "40.26"], [2, "NaN"]] }], ["instance"], 1), { "1.1.1.1": [[1, 40.3]] });
  const before: History = { cpu: { a: [[1, 1]] } };
  const r = await readHistory(before, NOW, async (expr) => {
    if (expr === LINES.cpu.expr) throw new Error("no");
    return [{ metric: {}, values: [[5, "2"]] }];
  });
  assert.deepEqual(r.data.cpu, before.cpu);
  assert.deepEqual(r.data.down, { "": [[5, 2]] });
  assert.equal(r.errors.length, 1);
  await assert.rejects(readHistory(before, NOW, () => Promise.reject(new Error("down"))), /down/);
});

test("search finds servers, databases, devices and disks by server name", () => {
  const h = hardware() as Hardware;
  const d = buildData({ rows: dataRows([db("sonarr-db")]), apps: [] }, NOW) as Data;
  const lab = { hardware: h, network: network() as Network, data: d };
  assert.deepEqual(searchLab("n1", lab).map((f) => f.open), ["server-n1", "disk-n1-fast", "disk-n1-disk"]);
  assert.deepEqual(searchLab("sonarr", lab).map((f) => [f.to, f.open]), [["/data", "db-sonarr-db"]]);
  assert.deepEqual(searchLab("shed", lab).map((f) => [f.open, f.kind]), [["wifi-Shed", "Offline"]]);
  assert.deepEqual(searchLab("", lab), []);
  assert.equal(when("2027-01-02T04:03:00Z", NOW), "2:33pm");
  assert.equal(when("2027-01-01T04:03:00Z", NOW), "Fri 2:33pm");
});

test("settings file: better device names must be text", () => {
  const file = (names: unknown) => JSON.stringify({ favourites: [], groups: [], apps: [], names });
  assert.deepEqual(parseStartPage(file({ "U6 Lite": "Shed" })).names, { "U6 Lite": "Shed" });
  assert.deepEqual(parseStartPage(file(undefined)).names, {});
  assert.throws(() => parseStartPage(file({ a: 1 })), /must be text/);
});

test("the web pods may ask exactly these queries, and the icons exist", () => {
  const np = readFileSync(new URL("../../../kubernetes/apps/ops/atlas/networkpolicy.yaml", import.meta.url), "utf8");
  const rule = new RegExp(`^${np.match(/path: '(\/api\/v1\/query.*)'/)![1]}$`);
  for (const q of [HARDWARE_QUERIES, NETWORK_QUERIES, DATA_QUERIES].flatMap((x) => Object.values(x))) assert.match(`/api/v1/query?${new URLSearchParams({ query: q })}`, rule);
  for (const i of ["unifi.png", ...network().services.flatMap((x) => x.icon ?? [])]) assert.ok(existsSync(new URL(`../web/public/icons/${i}`, import.meta.url)), i);
});

test("history is saved, replaced, and read back by the web", async () => {
  const pg = new PGlite();
  const db = drizzle(pg);
  await migrate(db, { migrationsFolder: new URL("../src/db/migrations", import.meta.url).pathname });
  const pool = pg as unknown as Parameters<typeof savedHistory>[0];
  assert.equal(await savedHistory(pool), null);
  for (const v of ["1", "2"]) await collectHistory(db as unknown as DB, NOW, async () => [{ metric: {}, values: [[5, v]] }]);
  const saved = await savedHistory(pool);
  assert.deepEqual(saved!.data.down, { "": [[5, 2]] });
  assert.equal(saved!.at, NOW.toISOString());
  await pg.close();
});
