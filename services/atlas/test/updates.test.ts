// The Updates page: reading GitHub, sorting updates into groups, versions and
// renewals. No network: GitHub is a fake fetch.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildUpdates, newer, savedUpdates, toUpdate, UPDATE_QUERIES, type UpdateResults } from "../src/api/updates.ts";
import type { DB } from "../src/collector/apply.ts";
import { client, collectUpdates, EMPTY, needsDetails, openUpdates, parseChanges, parseHolds, parseReview, parseSkipped, parseTitle, readUpdates, type ReviewFacts, type UpdateDetails, type UpdatePr } from "../src/collector/github.ts";
import type { Sample } from "../src/collector/prom.ts";
import { MIGRATIONS_DIR } from "../src/db/client.ts";
import * as schema from "../src/db/schema.ts";
import type { Updates } from "../web/src/lib/api.ts";
import { isOld, updatesHeadline, updatesSummary, weekdayTime } from "../web/src/lib/updates.ts";

const now = new Date("2027-01-02T02:00:00Z");
const s = (value: number, metric: Record<string, string> = {}): Sample => ({ metric, value: [0, String(value)] });
const review = (o: Partial<ReviewFacts> = {}): ReviewFacts => ({ restarts: 0, downtime: 0, immutable: 0, lost: 0, migrations: false, data: false, vulns: null, stale: [], builds: [], related: [], ...o });
const details = (o: Partial<UpdateDetails> = {}): UpdateDetails => ({ readAt: now.toISOString(), sha: "a", updatedAt: "u", checks: { failed: [], running: [], passed: 9 }, conflict: false, review: review(), holds: null, ...o });
const pr = (o: Partial<UpdatePr> = {}): UpdatePr => ({ number: 1, title: "t", name: "thing", from: ["1.0"], to: "1.1", labels: ["renovate"], createdAt: "2026-12-24T01:00:00Z", updatedAt: "u", sha: "a", details: details(), ...o });
const sort = (o: Partial<UpdatePr>) => toUpdate(pr(o), [], now);

describe("reading Renovate's texts", () => {
  test("titles", () => {
    const t = (x: string) => Object.values(parseTitle(x));
    assert.deepEqual(t("chore(deps): update ghcr.io/linuxserver/bazarr docker tag to v1.6.3-ls380"), ["bazarr", "1.6.3-ls380"]);
    assert.deepEqual(t("fix(deps): update dependency hono to v5.0.8"), ["hono", "5.0.8"]);
    assert.deepEqual(t("fix(deps): update dependency @tanstack/react-query to v5.109.0"), ["@tanstack/react-query", "5.109.0"]);
    assert.deepEqual(t("chore(deps): update dependency kubernetes-sigs/gateway-api to v1.7.1"), ["gateway-api", "1.7.1"]);
    assert.deepEqual(t("chore(deps): update kubernetes to v1.37.4"), ["kubernetes", "1.37.4"]);
    assert.deepEqual(t("Update Helm release argo-cd to v10.21.2"), ["argo-cd", "10.21.2"]);
    assert.deepEqual(t("chore(deps): update cnpg postgresql"), ["cnpg postgresql", null]);
  });

  test("the table of changes, in both of Renovate's layouts", () => {
    const body = "| Package | Update | Change |\n|---|---|---|\n| [kubelet](https://x) | minor | `v1.36.8` → `v1.37.4` |\n| registry.k8s.io/x | minor | `1.37.1` → `v1.37.4` |\n| [hono](https://hono.dev) | [`5.0.7` → `5.0.8`](https://r) | ![age](x) |\ntext `a` → `b`";
    assert.deepEqual(parseChanges(body), { from: ["1.36.8", "1.37.1", "5.0.7"], to: ["1.37.4", "5.0.8"] });
  });

  test("the updates we closed", () => {
    const body = "## Open\n\n - [ ] <!-- rebase-branch=a -->[update a to v1](../pull/1)\n\n## PR Closed (Blocked)\n\n - [ ] <!-- recreate-branch=renovate/x -->[chore(deps): update dependency langfuse to v4.18.0](../pull/597)\n\n## Detected Dependencies\n - [ ] <!-- recreate-branch=no -->[b](../pull/2)";
    assert.deepEqual(parseSkipped(body), [{ number: 597, name: "langfuse", to: "4.18.0" }]);
    assert.deepEqual(parseSkipped("nothing"), []);
  });

  test("the checks' data lines; anything odd is no data", () => {
    const line = (d: unknown) => `<!-- render-diff -->\n<!-- upgrade-review-data ${JSON.stringify(d)} -->\ntext`;
    assert.deepEqual(parseReview(line({ v: 1, ...review({ restarts: 2, related: [7] }) })), review({ restarts: 2, related: [7] }));
    assert.equal(parseReview(line({ v: 2, ...review() })), null);
    assert.equal(parseReview(line({ v: 1, ...review(), restarts: "2" })), null);
    assert.equal(parseReview(line({ v: 1, ...review(), vulns: {} })), null);
    assert.equal(parseReview("<!-- upgrade-review-data {broken -->"), null);
    assert.equal(parseReview("no line"), null);
    const checks = [{ rule: "cilium-k8s", hold: true, text: "a \u2014 b" }];
    assert.deepEqual(parseHolds(`<!-- upstream-deps -->\n<!-- upstream-deps-data {"v":1,"checks":[{"rule":"cilium-k8s","hold":true,"text":"a \\u2014 b"}]} -->`), checks);
  });
});

describe("groups", () => {
  test("ready only when everything is known and passed", () => {
    assert.deepEqual([sort({}).group, sort({}).why], ["ready", "All checks pass. Nothing restarts when you merge."]);
    assert.equal(sort({ details: details({ review: review({ restarts: 1, downtime: 1 }) }) }).why, "All checks pass. 1 workload restarts when you merge, with a short outage.");
    for (const d of [null, details({ review: null }), details({ checks: { failed: [], running: ["scan"], passed: 8 } }), details({ checks: { failed: [], running: [], passed: 0 } })]) assert.equal(sort({ details: d }).group, "checking");
  });

  test("a library inside our own image is work, not ready", () => {
    const u = sort({ name: "hono", details: details({ review: review({ builds: ["atlas"] }) }) });
    assert.deepEqual([u.group, u.why, u.about], ["work", "Atlas needs a new image and a short restart to use it.", "Used inside Atlas"]);
    assert.ok(!u.facts.some((f) => f.text === "Nothing restarts"));
  });

  test("anything in the way is work", () => {
    const work: Partial<UpdatePr>[] = [
      { labels: ["stale-patch"], details: null },
      { details: details({ review: review({ stale: [{ file: "f", runs: "v1", upstream: "v2" }] }) }) },
      { details: details({ checks: { failed: ["lint"], running: ["scan"], passed: 3 } }) },
      { details: details({ conflict: true }) },
      { details: details({ review: review({ immutable: 1 }) }) },
      { details: details({ review: review({ lost: 1 }) }) },
      { details: details({ review: review({ migrations: true }) }) },
      { details: details({ review: review({ vulns: { fixed: 0, introduced: 2, fixedKev: 0 } }) }) },
      { labels: ["needs-planning"] },
      { labels: ["tracking-only"] },
    ];
    for (const w of work) assert.equal(sort(w).group, "work", JSON.stringify(w));
    assert.equal(sort(work[2]!).why, 'The check "lint" fails.');
  });

  test("held on upstream: waits, says why, and expected failures don't show", () => {
    const u = sort({
      name: "kubernetes",
      labels: ["upstream-hold", "tracking-only"],
      details: details({
        checks: { failed: ["sops-mac", "tracking-only", "upstream-deps"], running: [], passed: 5 },
        holds: [
          { rule: "talos-k8s", hold: false, text: "Talos supports it." },
          { rule: "cilium-k8s", hold: true, text: "Cilium 1.20 is tested up to 1.36." },
          { rule: "k8s-upgrade-order", hold: true, text: "Kubernetes upgrades go one minor at a time: 1.36 → 1.37 first, then 1.38." },
        ],
      }),
    });
    assert.deepEqual([u.group, u.why, u.name, u.icon], ["waiting", "Comes after 1.37. Waiting for a Cilium release that supports it.", "Kubernetes", "kubernetes.png"]);
    assert.ok(!u.facts.some((f) => f.tone === "bad"));
    assert.ok(u.facts.some((f) => f.text.includes("Never merge")));
    assert.equal(sort({ labels: ["upstream-hold"], details: null }).why, "Waiting for another project's release.");
  });
});

describe("the page", () => {
  const prom: UpdateResults = {
    nodes: ["talos1", "talos2"].map((node) => s(1, { node, os_image: "Talos (v1.15.0)", kernel_version: "7.3.10-talos", container_runtime_version: "containerd://2.3.9", kubelet_version: "v1.36.8" })),
    routeros: [s(1, { device: "router", version: "6.49.24", latest: "6.49.24" }), s(1, { device: "switch", version: "7.24.8", latest: "7.24.9" })],
    routerosPending: [s(0, { device: "router" }), s(1, { device: "switch" })],
    wifi: [s(1, { name: "a", version: "6.7.63.15909" })],
    wifiPending: [s(0, { name: "a" })],
    unifiPending: [s(0, { __name__: "unpoller_controller_update_available" })],
    unifi: [s(1, { version: "11.1.69", console_version: "6.1.13" })],
    expiry: [s(58.4, { item: "github-pat-wsl-admin", renews: "manual" }), s(335, { item: "admin-kubeconfig", renews: "manual" }), s(334, { item: "admin-talosconfig", renews: "manual" }), s(61, { item: "wildcard", renews: "auto" }), s(5, { item: "late", renews: "auto" }), s(100, { item: "x.net", renews: "auto", kind: "domain" })],
    renewsIn: [s(56, { item: "b" }), s(31.2, { item: "wildcard" })],
  };
  const saved = (o: Partial<typeof EMPTY> = {}) => ({ data: { ...EMPTY, releases: { talos: "1.15.0", kubernetes: ["1.38.0", "1.37.4", "1.36.8", "1.36.7"] }, ...o }, fetchedAt: "2027-01-02T01:55:00Z" });

  test("versions", () => {
    const u = buildUpdates({ saved: saved(), prom, apps: [] }, now);
    const t = Object.fromEntries(u.lines.map((l) => [l.key, `${l.version} ${l.tone} ${l.text}`]));
    assert.equal(t.kubernetes, "1.36.8 ok Newest 1.36. 1.38.0 is the newest release.");
    assert.equal(t.talos, "1.15.0 ok Up to date on all 2 nodes");
    assert.equal(t.router, "6.49.24 ok Up to date. Version 7 is a planned move.");
    assert.equal(t.switch, "7.24.8 warn 7.24.9 is out.");
    assert.equal(t.wifi, "6.7.63 ok Up to date");
    assert.match(t["unifi-os"]!, /off Could not check/);
    assert.deepEqual(u.lines.filter((l) => l.key.startsWith("unifi")).map((l) => l.version), ["11.1.69", "6.1.13"]);
    const behind = buildUpdates({ saved: saved({ releases: { talos: "1.15.1", kubernetes: ["1.36.10", "1.36.9"] } }), prom, apps: [] }, now).lines;
    assert.deepEqual(behind.slice(0, 2).map((l) => [l.tone, l.text]), [["warn", "1.36.10 is out"], ["warn", "1.15.1 is out"]]);
    assert.ok(newer("1.36.10", "1.36.9") && !newer("1.36.9", "1.36.9"));
  });

  test("renewals: the two admin certificates are one line, a late automatic one is stuck", () => {
    const r = buildUpdates({ saved: saved(), prom, apps: [] }, now).renewals!;
    assert.deepEqual(r.manual.map((m) => [m.name, m.days]), [["GitHub token", 58], ["Admin certificates", 334]]);
    assert.deepEqual([r.auto, r.stuck.map((x) => x.name), r.next?.name, r.domains[0]?.name], [3, ["late"], "wildcard", "x.net"]);
  });

  test("missing data is never shown as up to date", () => {
    const u = buildUpdates({ saved: undefined, prom: {}, apps: [] }, now);
    assert.ok(u.lines.every((l) => l.tone === "off"));
    assert.deepEqual([u.renewals, u.databaseDown, updatesHeadline(u as Updates)], [null, true, "Updates can't be read"]);
    assert.equal(updatesHeadline(buildUpdates({ saved: null, prom, apps: [] }, now) as Updates), "No updates read yet");
    const unknown = buildUpdates({ saved: saved({ releases: EMPTY.releases }), prom, apps: [] }, now).lines;
    assert.deepEqual(unknown.slice(0, 2).map((l) => l.tone), ["off", "off"]);
  });

  test("order, wording and only the last 7 days of merges", () => {
    const open = [pr({ number: 3, labels: ["upstream-hold"] }), pr({ number: 2, labels: ["stale-patch"] }), pr({ number: 9 })];
    const merged = [{ number: 5, name: "searxng", to: "2027", at: "2027-01-01T15:56:09Z" }, { number: 4, name: "old", to: "1", at: "2026-12-25T00:00:00Z" }];
    const u = buildUpdates({ saved: saved({ open, merged }), prom, apps: [] }, now) as Updates;
    assert.deepEqual(u.updates.map((x) => x.number), [9, 2, 3]);
    assert.deepEqual(u.merged.map((m) => m.number), [5]);
    assert.deepEqual([updatesHeadline(u), updatesSummary(u), isOld(u)], ["1 update ready to merge", "1 needs work first, 1 is waiting upstream.", false]);
    assert.equal(weekdayTime("2027-01-01T15:56:09Z"), "Sat 2:26am");
    assert.ok(isOld({ ...u, github: "2027-01-01T20:00:00Z" }));
    assert.equal(updatesHeadline({ ...u, updates: [] }), "Everything is up to date");
  });

  test("the network policy allows the requests made, and the icons exist", () => {
    const np = readFileSync(new URL("../../../kubernetes/apps/ops/atlas/networkpolicy.yaml", import.meta.url), "utf8");
    const rule = new RegExp(`^${np.match(/path: '(\/api\/v1\/query.*)'/)![1]}$`);
    for (const q of Object.values(UPDATE_QUERIES)) assert.match(`/api/v1/query?${new URLSearchParams({ query: q })}`, rule);
    assert.match(np, /matchName: api\.github\.com/);
    for (const i of ["kubernetes.png", "mikrotik.png", "unifi.png"]) assert.ok(existsSync(new URL(`../web/public/icons/${i}`, import.meta.url)), i);
  });
});

describe("reading GitHub", () => {
  const api = (n: number, o: Record<string, unknown> = {}) => ({ number: n, title: `chore(deps): update x${n} to v2`, body: "", user: { login: "renovate[bot]" }, labels: [], created_at: "2026-12-30T00:00:00Z", updated_at: "u", head: { sha: `s${n}`, repo: { full_name: "IonBlaster77/homelab" } }, ...o });
  /** Answers by the start of the path; counts requests. */
  const fake = (answers: Record<string, unknown>, left = 50) => {
    const asked: string[] = [];
    const f = (async (url: string) => {
      const path = url.replace("https://api.github.com", "");
      asked.push(path);
      const key = Object.keys(answers).filter((k) => path.includes(k)).sort((a, b) => b.length - a.length)[0];
      const body = key === undefined ? undefined : answers[key];
      return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 500 : 200, headers: { "x-ratelimit-remaining": String(left - asked.length) } });
    }) as unknown as typeof fetch;
    return { f, asked };
  };
  const full = (list: unknown[]) => ({
    "/pulls?state=open": list,
    "/check-runs": { check_runs: [{ name: "lint", status: "completed", conclusion: "success" }, { name: "scan", status: "completed", conclusion: "skipped" }] },
    "/comments": [
      { user: { login: "stranger" }, body: `<!-- upgrade-review-data ${JSON.stringify({ v: 1, ...review({ restarts: 99 }) })} -->` },
      { user: { login: "github-actions[bot]" }, body: `<!-- upgrade-review-data ${JSON.stringify({ v: 1, ...review({ restarts: 1 }) })} -->` },
    ],
    "/pulls/": { mergeable: true },
    "/search/issues": { items: [{ number: 8, title: "Update dependency renovate to v45.61.0", pull_request: { merged_at: "2027-01-01T10:00:00Z" } }] },
    "/issues/1": { body: "" },
    "talos/releases/latest": { tag_name: "v1.15.0" },
    "kubernetes/releases": [{ tag_name: "v1.39.0-alpha.1", prerelease: true, draft: false }, { tag_name: "v1.38.0", prerelease: false, draft: false }],
  });

  test("only Renovate's own pull requests, and facts only from our checks", async () => {
    const list = [api(1), api(2, { user: { login: "stranger" } }), api(3, { head: { sha: "s", repo: { full_name: "stranger/homelab" } } }), api(4, { head: { sha: "s", repo: null } })];
    assert.deepEqual(openUpdates(list as never, []).map((p) => p.number), [1]);
    const { data, stats } = await readUpdates(EMPTY, now, client(fake(full(list)).f));
    assert.deepEqual(stats.errors, []);
    assert.equal(data.open[0]!.details!.review!.restarts, 1);
    assert.deepEqual(data.releases, { talos: "1.15.0", kubernetes: ["1.38.0"] });
    assert.deepEqual(data.merged, [{ number: 8, name: "renovate", to: "45.61.0", at: "2027-01-01T10:00:00Z" }]);
  });

  test("an unchanged pull request costs nothing the next time", async () => {
    const first = await readUpdates(EMPTY, now, client(fake(full([api(1)])).f));
    const g = fake(full([api(1)]));
    await readUpdates(first.data, new Date(now.getTime() + 600_000), client(g.f));
    assert.deepEqual(g.asked.length, 1);
    const p = first.data.open[0]!;
    assert.ok(needsDetails({ ...p, sha: "new" }, now) && needsDetails({ ...p, updatedAt: "new" }, now) && needsDetails(p, new Date(now.getTime() + 7 * 3_600_000)) && !needsDetails(p, now));
  });

  test("stops before the allowance runs out, and keeps what it had", async () => {
    const before = { ...EMPTY, merged: [{ number: 1, name: "kept", to: null, at: now.toISOString() }], hourlyAt: null };
    const g = fake(full([api(1), api(2), api(3)]), 24);
    const { data, stats } = await readUpdates(before, now, client(g.f));
    assert.ok(g.asked.filter((p) => !p.startsWith("/search")).length <= 6, String(g.asked.length));
    assert.ok(stats.errors.length > 0 && data.open.length === 3);
    assert.equal(data.open.at(-1)!.details, null);
  });

  test("a failed part keeps its old value; a failed list fails the run", async () => {
    const { "/search/issues": _, ...rest } = full([api(1)]);
    const old = [{ number: 1, name: "kept", to: null, at: now.toISOString() }];
    const { data, stats } = await readUpdates({ ...EMPTY, merged: old }, now, client(fake(rest).f));
    assert.deepEqual([data.merged, data.hourlyAt, stats.errors.length], [old, null, 1]);
    await assert.rejects(readUpdates(EMPTY, now, client(fake({}).f)), /HTTP 500/);
  });

  test("saved, replaced, and kept when GitHub is away", async () => {
    const lite = new PGlite();
    const db = drizzle(lite, { schema });
    const pool = { query: (q: string) => lite.query(q) } as never;
    assert.equal(await savedUpdates(pool), null); // no table yet
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    assert.equal(await savedUpdates(pool), null);
    await collectUpdates(db as unknown as DB, now, client(fake(full([api(1)])).f));
    await collectUpdates(db as unknown as DB, new Date(now.getTime() + 600_000), client(fake(full([api(1), api(2)])).f));
    await assert.rejects(collectUpdates(db as unknown as DB, new Date(now.getTime() + 1_200_000), client(fake({}).f)));
    const r = (await savedUpdates(pool))!;
    assert.deepEqual([r.data.open.length, r.fetchedAt], [2, new Date(now.getTime() + 600_000).toISOString()]);
    await lite.close();
  });
});
