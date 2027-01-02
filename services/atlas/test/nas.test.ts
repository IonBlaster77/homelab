// The NAS's shared folders and disks: collector/nas.ts, and what the Hardware
// page says about them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildHardware } from "../src/api/hardware.ts";
import type { AppEntry } from "../src/api/start-page.ts";
import type { DB } from "../src/collector/apply.ts";
import { collectNas, type Nas, type NasCopy, nasReader, toNas } from "../src/collector/nas.ts";
import { MIGRATIONS_DIR } from "../src/db/client.ts";
import * as schema from "../src/db/schema.ts";

const NOW = new Date("2027-01-02T06:00:00Z");
const MIB = 1024 * 1024;
const SHARES = { shares: [{ name: "small", quota_value: 1000, share_quota_used: 950.5 }, { name: "big", quota_value: 0, share_quota_used: 4000 }] };
const STORAGE = { disks: [{ name: "Drive 1", status: "normal", smart_status: "normal", temp: 34 }, { name: "Drive 2", status: "normal", smart_status: "failing", temp: 40 }], volumes: [{ status: "normal", size: { total: "10000000000", used: "5000000000" } }] };
const good: Nas = toNas(SHARES, { ...STORAGE, disks: [STORAGE.disks[0]!] });
const copy = (data: Nas | null = good, ok = true, at: string | null = NOW.toISOString()): NasCopy => ({ ok, at, data });
const entry: AppEntry = { name: "NAS", about: "Box", group: "Devices", icon: "x.png", url: "http://nas", check: "x" };
const page = (nasCopy: NasCopy | null) => buildHardware({ rows: {}, devices: [entry], checks: new Map([["NAS", [{ metric: {}, value: [0, "1"] as [number, string] }]]]), history: null, nas: nasCopy }, NOW);
const said = (c: NasCopy | null) => page(c).notices.filter((n) => n.title !== "Prometheus is not answering").map((n) => [n.tone, n.kind, n.title]);

test("sizes become bytes, no limit stays no limit, biggest first", () => {
  const n = toNas(SHARES, STORAGE);
  assert.deepEqual(n.shares, [{ name: "big", used: 4000 * MIB, limit: null }, { name: "small", used: Math.round(950.5 * MIB), limit: 1000 * MIB }]);
  assert.deepEqual(n.space, { used: 5e9, total: 1e10 });
  assert.deepEqual(n.disks.map((d) => d.healthy), [true, false]);
  // Nothing missing is ever healthy, or empty.
  assert.deepEqual([toNas(SHARES, {}).healthy, toNas(SHARES, {}).space], [false, null]);
  assert.throws(() => toNas({ shares: [{ name: "x" }] }, STORAGE), /no size/);
});

test("signs in, reads, signs out; the password is never in an address or an error", async () => {
  const env = { NAS_URL: "http://nas", NAS_USER: "me", NAS_PASSWORD: "s3cret&" };
  const calls: [string, string, string][] = [];
  const nas = (broken = "") => nasReader(env, async (url, init) => {
    const q = new URL(url).searchParams;
    calls.push([init?.method ?? "GET", `${q.get("api")} ${q.get("method")}`, new Headers(init?.headers).get("cookie") ?? ""]);
    assert.ok(!url.includes("s3cret"));
    if (q.get("method") === broken) return Response.json({ success: false, error: { code: 400 } });
    return Response.json({ success: true, data: q.get("method") === "login" ? { sid: "S" } : q.get("method") === "list" ? SHARES : q.get("method") === "load_info" ? STORAGE : {} });
  })!;
  assert.equal((await nas()()).shares.length, 2);
  assert.deepEqual(calls.map((c) => c.join(" ")), ["POST SYNO.API.Auth login ", "GET SYNO.Core.Share list id=S", "GET SYNO.Storage.CGI.Storage load_info id=S", "GET SYNO.API.Auth logout id=S"]);
  calls.length = 0;
  await assert.rejects(nas("list")(), /shared folders/);
  assert.equal(calls.at(-1)![1], "SYNO.API.Auth logout");
  await assert.rejects(nas("login")(), (e: Error) => /wrong name or password/.test(e.message) && !e.message.includes("s3cret"));
  assert.equal(nasReader({ ...env, NAS_PASSWORD: "" }), null);
});

test("a failed read keeps the last copy, marked as old", async () => {
  const d = drizzle(new PGlite(), { schema });
  await migrate(d, { migrationsFolder: MIGRATIONS_DIR });
  const db: DB = d;
  const saved = async () => (await db.select().from(schema.sourceSnapshots))[0]!.data as NasCopy;
  const fail = () => Promise.reject(new Error("away"));
  assert.match((await collectNas(db, NOW, fail)).error!, /away/);
  assert.deepEqual(await saved(), { ok: false, at: null, data: null });
  await collectNas(db, NOW, async () => good);
  await collectNas(db, new Date(NOW.getTime() + 60_000), fail);
  assert.deepEqual(await saved(), copy(good, false));
});

test("the page: how full each folder is, and what needs a look", () => {
  const shares = page(copy()).nas!.shares!;
  assert.deepEqual(shares.map((s) => [s.name, s.full, s.free]), [["big", null, 5e9], ["small", 95, Math.round(49.5 * MIB)]]);
  assert.deepEqual(said(copy()), [["bad", "full", "The small folder is almost full"]]);
  assert.deepEqual(said(copy({ ...good, shares: [{ name: "a", used: 90, limit: 100 }] })), [["warn", "full", "The a folder is almost full"]]);
  assert.deepEqual(said(copy({ ...good, shares: [] , disks: toNas(SHARES, STORAGE).disks, healthy: false })).map((n) => n[1]), ["disk", "disk"]);
  // Not set up is not news. Nothing for hours is.
  assert.deepEqual([said(null), page(null).nas!.shares], [[], null]);
  assert.deepEqual(said(copy(null, false, null)), [["warn", "missing", "The NAS's folders could not be read"]]);
  const old = new Date(NOW.getTime() - 4 * 3_600_000).toISOString();
  assert.deepEqual(said(copy({ ...good, shares: [] }, false, old)), [["warn", "missing", "The NAS's folders could not be read"]]);
});
