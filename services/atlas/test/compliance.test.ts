// The Compliance page: score, what to fix, rules, exceptions, keys; and the
// collector step that saves the rules.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildCompliance, COMPLIANCE_QUERIES, openViolations, savedRules, type ComplianceInputs, type ComplianceRows } from "../src/api/compliance.ts";
import { parseStartPage, type AppEntry } from "../src/api/start-page.ts";
import type { DB } from "../src/collector/apply.ts";
import { collectRules, toRules } from "../src/collector/rules.ts";
import type { Compliance } from "../web/src/lib/api.ts";
import { ruleState, searchLab } from "../web/src/lib/lab.ts";

const NOW = new Date("2027-01-02T06:00:00Z");
const s = (value: number, metric: Record<string, string> = {}) => ({ metric, value: [0, String(value)] as [number, string] });
const result = (policy: string, r: string, n: number, category = "Access control") => s(n, { policy, category, result: r });
const meta = (name: string, a: Record<string, string>) => ({ metadata: { name, annotations: a } });
const K = "policies.kyverno.io";

const saved = toRules(
  [
    { ...meta("ms-15-no-default-sa", { [`${K}/title`]: "MS-15 Dedicated ServiceAccount", [`${K}/category`]: "Access control", [`${K}/description`]: "Use your own. See docs/x.md." }), spec: { validationActions: ["Audit"] } },
    { ...meta("ms-26-pq", { [`${K}/title`]: "MS-26 Key exchange", [`${K}/category`]: "Cryptography" }), spec: { validationActions: ["Audit"] } },
    { ...meta("disallow-x", { [`${K}/title`]: "Disallow X", [`${K}/category`]: "Pod Security Standards (Baseline)" }), spec: { validationActions: ["Deny"] } },
  ] as never,
  [{ ...meta("old", { "homelab/reason": "Because.", "homelab/expires": "2027-01-01" }), spec: { policyRefs: [{ name: "disallow-x" }] } }, { ...meta("fine", { "homelab/reason": "Because.", "homelab/expires": "2027-06-21" }), spec: {} }] as never,
);
const secret = (container: string, severity = "Critical") => s(1, { namespace: "media", resource_kind: "ReplicaSet", resource_name: "getter-7768745876", image_repository: "x/getter", image_tag: "v1", severity, container });
const rows = (): ComplianceRows => ({
  results: [result("ms-15-no-default-sa", "pass", 1990), result("ms-15-no-default-sa", "fail", 1), result("ms-26-pq", "fail", 1, "Cryptography"), result("disallow-x", "pass", 10, "Pod Security Standards (Baseline)")],
  checked: [s(NOW.getTime() / 1000 - 300)],
  fixed: [s(13)],
  secrets: [secret("a", "Low"), secret("b")],
  keys: [s(1, { secret_namespace: "a", secret: "good" }), s(0, { secret_namespace: "paper", secret: "db-server" })],
  keyInfo: [s(1, { secret_namespace: "paper", secret: "db-server", algorithm: "RSA", bits: "2048" })],
  servers: [s(0, { target: "talos-api" }), s(1, { target: "gateway" })],
  quantum: [s(1, { target: "talos-api" }), s(0, { target: "gateway" })],
});
const apps = [
  { name: "Getter", about: "", group: "g", icon: "getter.png", url: "https://x", workload: "media/Deployment/getter" },
  { name: "Paper", about: "", group: "g", icon: "lucide:x", url: "https://x", workload: "paper/Deployment/paper", parked: "later" },
] as AppEntry[];
const build = (over: Partial<ComplianceInputs> = {}) =>
  buildCompliance({ rows: rows(), history: null, saved, violations: [{ policy: "ms-15-no-default-sa", namespace: "n", kind: "Pod", name: "p", message: "", since: NOW.toISOString() }], exposure: new Map([["media/Deployment/getter", "lan"]]), apps, words: { "ms-26-pq": { title: "{n} waits", text: "Later.", waiting: true } }, ...over }, NOW);

test("score rounds down, areas and rules in plain words", () => {
  const c = build();
  assert.equal(c.headline, "99.9% of checks pass");
  assert.equal(c.summary, "2,000 pass, 2 do not.");
  assert.deepEqual(c.areas.map((a) => [a.name, a.fail]), [["Access control", 1], ["Cryptography", 1], ["Container safety, basic", 0]]);
  const r = c.rules.find((x) => x.code === "MS-15")!;
  assert.deepEqual([r.name, r.about, r.blocks, r.failing[0]!.name], ["Dedicated ServiceAccount", "Use your own.", false, "p"]);
  assert.equal(c.rules.find((x) => x.id === "disallow-x")!.blocks, true);
  assert.equal(build({ rows: { ...rows(), results: [result("disallow-x", "pass", 10)] } }).headline, "100.0% of checks pass");
  assert.equal(build({ rows: { ...rows(), results: [result("a", "pass", 99_999), result("a", "fail", 1)] } }).score, 99.9);
});

test("what to fix: secrets once per image, waiting rules quiet, late exceptions, older keys", () => {
  const c = build();
  assert.deepEqual(c.notices.map((n) => [n.tone, n.title]), [
    ["bad", "Secret found inside the Getter image"],
    ["warn", "Dedicated ServiceAccount: 1 to fix"],
    ["off", "1 waits"],
    ["warn", "1 exception past the end date"],
    ["off", "1 certificate uses older keys"],
  ]);
  assert.deepEqual([c.secrets.length, c.secrets[0]!.severity, c.secrets[0]!.reach], [1, "Critical", "lan"]);
  assert.deepEqual(c.certificates, { total: 2, weak: [{ name: "db-server", text: "Paper, which is parked", key: "RSA 2048" }], servers: ["Talos"] });
  assert.deepEqual(c.quantum, { ready: ["Talos"], waiting: ["The web gateway"] });
  assert.deepEqual(c.exceptions!.map((e) => e.late), [true, false]);
});

test("nothing missing looks healthy", () => {
  const c = build({ rows: {}, saved: null, violations: undefined, exposure: undefined });
  assert.deepEqual([c.score, c.headline, c.exceptions, c.certificates, c.quantum], [null, "The results could not be read", null, null, null]);
  assert.equal(c.notices[0]!.tone, "bad");
  assert.ok(c.notices.some((n) => n.title === "Some details are missing"));
  assert.ok(build({ rows: { ...rows(), checked: [s(NOW.getTime() / 1000 - 7200)] } }).notices.some((n) => n.title === "These results are old"));
  assert.ok(build({ rows: { ...rows(), results: [] } }).notices.some((n) => n.title === "No results from the rules"));
  assert.equal(build({ saved: null }).rules[0]!.blocks, null);
  const e = build({ rows: { ...rows(), results: [result("disallow-x", "error", 3)] } });
  assert.equal(ruleState(e.rules.find((r) => r.id === "disallow-x")! as Compliance["rules"][number]), "Not checked");
  assert.ok(e.notices.some((n) => n.title === "1 rule could not check everything"));
});

test("rules are saved and read back; an empty answer keeps the last copy", async () => {
  const pg = new PGlite();
  const db = drizzle(pg) as unknown as DB;
  await migrate(drizzle(pg), { migrationsFolder: new URL("../src/db/migrations", import.meta.url).pathname });
  const pool = pg as unknown as Parameters<typeof savedRules>[0];
  assert.equal(await savedRules(pool), null);
  const one = meta("a", {});
  assert.deepEqual(await collectRules(db, NOW, async () => [[one as never], []]), { rules: 1, blocking: 1, exceptions: 0 });
  await assert.rejects(collectRules(db, NOW, async () => [[], []]), /no rules/);
  assert.equal((await savedRules(pool))!.rules[0]!.id, "a");
  assert.deepEqual(await openViolations(pool), []);
  await pg.close();
});

test("queries allowed, settings checked, rules searchable", () => {
  const dir = new URL("../../../kubernetes/apps/ops/atlas/", import.meta.url);
  const rule = new RegExp(`^${readFileSync(new URL("networkpolicy.yaml", dir), "utf8").match(/path: '(\/api\/v1\/query.*)'/)![1]}$`);
  for (const q of Object.values(COMPLIANCE_QUERIES)) assert.match(`/api/v1/query?${new URLSearchParams({ query: q })}`, rule);
  const file = (rules: unknown) => JSON.stringify({ favourites: [], groups: [], apps: [], rules });
  assert.deepEqual(parseStartPage(file(undefined)).rules, {});
  assert.throws(() => parseStartPage(file({ a: { title: "x" } })), /title and text/);
  assert.throws(() => parseStartPage(file({ a: { title: "x", text: "y", waiting: "yes" } })), /waiting/);
  assert.deepEqual(searchLab("ms-15", { compliance: build() as Compliance }).map((f) => [f.to, f.open]), [["/compliance", "rule-ms-15-no-default-sa"]]);
});
