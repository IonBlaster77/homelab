// The Media page, and the collector step that reads the media apps.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildMedia, savedMedia, type MediaInputs } from "../src/api/media.ts";
import type { AppEntry } from "../src/api/start-page.ts";
import type { DB } from "../src/collector/apply.ts";
import { collectMedia, mediaWanted, plainReason, readers, readMedia, toFilms, toNzbget, toPlaying, toQueue, toSites, toTorrents, type MediaCopy } from "../src/collector/media.ts";
import type { Media } from "../web/src/lib/api.ts";
import { siteText } from "../web/src/lib/lab.ts";

const NOW = new Date("2027-01-02T10:00:00Z");
const at = NOW.toISOString();
const s = (value: number) => [{ metric: {}, value: [0, String(value)] as [number, string] }];
const ok = <T>(data: T) => ({ ok: true, at, data });
const queue = (total: number, names: string[] = [], stuck: { title: string; why: string }[] = []) => ok({ total, names, stuck });
const full = (): MediaCopy => ({
  nzbget: ok({ rate: 24e6, left: 34e9, unpacking: 3, paused: false, today: 24e9, month: 32e9 }),
  torrents: ok({ rate: 0, left: 0, unfinished: 0, sharing: 32, failed: 0 }),
  episodeQueue: queue(57, ["A", "B", "C", "D"]),
  filmQueue: queue(1, ["Film"]),
  films: ok({ have: 62, missing: 10, findable: 4 }),
  series: ok({ count: 82, missing: 1690 }),
  subtitles: ok({ films: 2, episodes: 380 }),
  sites: ok([
    { name: "Bad", on: true, kind: "Torrents", use: { searches: 328, failed: 134, downloads: 3, ms: 606 } },
    { name: "Few", on: true, kind: "Torrents", use: { searches: 1, failed: 1, downloads: 0, ms: 289 } },
    { name: "Off", on: false, kind: "Torrents", use: null },
  ]),
});
const apps = [{ name: "Sonarr", about: "TV library", group: "g", icon: "sonarr.png", url: "https://sonarr.example", workload: "media/Deployment/sonarr" }] as AppEntry[];
const build = (data: MediaCopy = full(), over: Partial<MediaInputs> = {}): Media => buildMedia({ rows: { size: s(19e12), used: s(8e12) }, saved: { data, at }, apps, ...over }, NOW);

test("a busy evening", () => {
  const m = build();
  assert.equal(m.headline, "Downloading at 24 MB/s");
  assert.equal(m.summary, "34 GB left, about 24 minutes.");
  assert.deepEqual(m.notices.map((n) => [n.title, n.text]), [["Bad fails often", "41% of its searches failed in the last 30 days. The other sites cover for it."]]);
  assert.deepEqual(m.now.map((r) => [r.title, r.text, r.value]), [
    ["NZBGet", "34 GB left, 3 unpacking", "24 MB/s"],
    ["qBittorrent", "Sharing 32, none unfinished", "Idle"],
    ["57 episodes in the queue", "A, B and 2 more", ""],
    ["1 film in the queue", "Film", ""],
  ]);
  assert.deepEqual(m.library.map((l) => [l.value, l.text]), [["62", "4 can be found now, 10 missing in all"], ["82", "1,690 episodes missing"], ["382", "missing"], ["24 GB", "today, 32 GB this month"]]);
  assert.deepEqual(m.space, { used: 8e12, total: 19e12 });
  assert.equal(m.apps[0]!.icon, "sonarr.png");
  assert.equal(siteText(m.sites![1]!), "Torrents. 1 search, 1 failed, 0 downloads");
  assert.equal(siteText(m.sites![2]!), "Torrents. No searches");
});

test("quiet, paused and stuck", () => {
  const quiet = full();
  quiet.nzbget = ok({ rate: 0, left: 0, unpacking: 0, paused: false, today: 0, month: 0 });
  assert.deepEqual([build(quiet).headline, build(quiet).summary], ["Nothing is downloading", "Nothing is waiting either."]);
  quiet.nzbget.data!.paused = true;
  quiet.nzbget.data!.left = 5e9;
  assert.equal(build(quiet).headline, "Downloads are paused");
  quiet.episodeQueue = queue(3, ["A"], [{ title: "A", why: "No files found" }]);
  const m = build(quiet);
  assert.deepEqual([m.notices[0]!.title, m.notices[0]!.open, m.stuck[0]!.app], ["1 download needs a look", "stuck", "Sonarr"]);
});

test("an app that does not answer is said, and its old speed is not shown as now", () => {
  const d = full();
  d.nzbget = { ...d.nzbget!, ok: false };
  d.series = { ...d.series!, ok: false };
  const m = build(d);
  assert.equal(m.headline, "NZBGet can't be checked");
  assert.equal(m.notices[0]!.title, "NZBGet and Sonarr are not answering");
  assert.deepEqual([m.now[0]!.text, m.now[0]!.tone], ["Not answering", "bad"]);
  assert.ok(m.library.some((l) => l.title === "Series"), "the library keeps its last numbers");
  assert.ok(!m.library.some((l) => l.title === "Downloaded"));
});

test("an old or missing copy is never shown as quiet", () => {
  const old = build(full(), { saved: { data: full(), at: "2027-01-02T09:00:00Z" } });
  assert.deepEqual([old.headline, old.notices[0]!.title, old.now[0]!.text], ["Downloads can't be checked", "The media numbers are old", "Not answering"]);
  assert.equal(build({}, { saved: null }).notices[0]!.title, "No media numbers yet");
  assert.equal(build({}, { saved: undefined, rows: {} }).space, null);
  assert.equal(build(full(), { rows: { size: s(100), used: s(96) } }).notices.at(-1)!.tone, "bad");
});

test("the apps' answers", () => {
  assert.equal(toNzbget({ DownloadRate: 5, RemainingSizeMB: 2 }).left, 2 * 1024 * 1024);
  const t = (state: string, progress: number, dlspeed = 0) => ({ state, progress, dlspeed, amount_left: progress < 1 ? 10 : 0 });
  assert.deepEqual(toTorrents([t("stalledUP", 1), t("stoppedUP", 1), t("downloading", 0.5, 7), t("error", 0.1)]), { rate: 7, left: 20, unfinished: 2, sharing: 1, failed: 1 });
  assert.deepEqual(toFilms([{ monitored: true, hasFile: true, isAvailable: true }, { monitored: true, hasFile: false, isAvailable: false }, { monitored: true, hasFile: false, isAvailable: true }, { monitored: false, hasFile: false, isAvailable: true }]), { have: 1, missing: 2, findable: 1 });
  const q = toQueue({ totalRecords: 3, records: [{ downloadId: "x", series: { title: "A" }, trackedDownloadStatus: "warning", statusMessages: [{ messages: ["Sample"] }] }, { downloadId: "x", series: { title: "A" }, trackedDownloadStatus: "warning", statusMessages: [{ messages: ["Sample"] }] }, { series: { title: "B" }, trackedDownloadStatus: "ok" }] });
  assert.deepEqual(q, { total: 3, names: ["A", "B"], stuck: [{ title: "A", why: "Only a short sample was found, not the whole video" }] });
  assert.match(plainReason(["No files found are eligible for import in /data/Show S01E01/Show S01E01.exe"]), /program instead of a video/);
  assert.deepEqual([plainReason([]), plainReason(["Not an upgrade"])], ["No reason given", "Not an upgrade"]);
  const sites = toSites([{ id: 1, name: "S", enable: true, protocol: "usenet", fields: [{ name: "apiKey", value: "secret-key" }] } as never], {});
  assert.deepEqual(sites, [{ name: "S", on: true, kind: "Usenet", use: null }]);
});

test("asks each app only what the network policy allows, with the login in a header", async () => {
  const env = { JELLYFIN_KEY: "k-7", NZBGET_USER: "u", NZBGET_PASSWORD: "pw-1", QBIT_USER: "u", QBIT_PASSWORD: "pw-2", SONARR_KEY: "k-3", RADARR_KEY: "k-4", BAZARR_KEY: "k-5", PROWLARR_KEY: "k-6" };
  const asked: string[] = [];
  const go = async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/login")) return new Response("Ok.", { headers: { "Set-Cookie": "SID=abc; HttpOnly" } });
    return new Response("{}", { status: 500 });
  };
  const { data, errors } = await readMedia({ films: ok({ have: 1, missing: 0, findable: 0 }) }, NOW, true, readers(env, NOW, go));
  const { readFileSync } = await import("node:fs");
  const policy = readFileSync(new URL("../../../kubernetes/apps/ops/atlas/networkpolicy.yaml", import.meta.url), "utf8");
  const rules = [...policy.slice(policy.indexOf("atlas-collector-media\n")).split("\n---\n")[0]!.matchAll(/method: (\w+)\n\s+path: '(.+)'/g)].map((m) => new RegExp(`^${m[1]} http://[a-z]+\\.media\\.svc:\\d+${m[2]}$`));
  assert.equal(rules.length, 12);
  for (const a of asked) assert.ok(rules.some((r) => r.test(a)), a);
  for (const r of rules) assert.ok(asked.some((a) => r.test(a)), `not used: ${r}`);
  assert.equal(errors.length, 9);
  assert.ok(!/pw-|k-\d/.test(asked.join() + errors.join()));
  assert.deepEqual(data.films, { ok: false, at, data: { have: 1, missing: 0, findable: 0 } });
  const refused = readers({ QBIT_USER: "u", QBIT_PASSWORD: "p" }, NOW, async () => new Response("Fails."));
  await assert.rejects(refused.torrents!(), /refused/);
  assert.equal(mediaWanted({}), false);
});

test("now playing: who, what, and what Jellyfin has to convert", () => {
  const item = { Name: "Gestalt", Type: "Episode", SeriesName: "Show", ParentIndexNumber: 4, IndexNumber: 8, RunTimeTicks: 3000e7, Path: "/data/secret-path" };
  const list = toPlaying([
    { UserName: "Idle", DeviceName: "Phone" },
    { UserName: "A", DeviceName: "TV", RemoteEndPoint: "192.0.2.9", NowPlayingItem: item, PlayState: { PositionTicks: 754e7, PlayMethod: "Transcode" }, TranscodingInfo: { IsVideoDirect: false, IsAudioDirect: false } } as never,
    { UserName: "B", Client: "Web", NowPlayingItem: { Name: "Film", Type: "Movie", ProductionYear: 1999, RunTimeTicks: 7500e7 }, PlayState: { PositionTicks: 3661e7, IsPaused: true, PlayMethod: "DirectPlay" } },
    { UserName: "C", DeviceName: "TV", NowPlayingItem: { Name: "News", Type: "TvChannel" }, PlayState: { PlayMethod: "Transcode" }, TranscodingInfo: { IsVideoDirect: true, IsAudioDirect: false } },
  ]);
  assert.ok(!/secret-path|192\.0/.test(JSON.stringify(list)), "addresses and paths are not kept");
  const m = build({ ...full(), playing: ok(list) });
  assert.deepEqual(m.playing!.list.map((p) => [p.title, p.text, p.note, p.percent, p.value, p.tone]), [
    ["Show, S4 E8", "Gestalt · A on TV", "12:34 of 50:00 · Jellyfin is converting the video", 25, "Playing", "warn"],
    ["Film (1999)", "B on Web", "1:01:01 of 2:05:00 · Plays as it is", 49, "Paused", "ok"],
    ["News", "C on TV", "Jellyfin is converting the sound", null, "Playing", "ok"],
  ]);
});

test("now playing: no key, no answer and nothing on are three different things", () => {
  assert.equal(build().playing, null);
  assert.deepEqual(build({ ...full(), playing: ok([]) }).playing, { answers: true, list: [] });
  const lost = build({ ...full(), playing: { ok: false, at, data: null } });
  assert.deepEqual([lost.playing!.answers, lost.notices[0]!.title], [false, "Jellyfin is not answering"]);
  // A key that was taken away leaves the last copy behind; it must not stay "now".
  assert.equal(build({ ...full(), playing: { ok: true, at: "2027-01-02T09:00:00Z", data: [] } }).playing!.answers, false);
});

test("between full reads only the live parts are asked, and all is saved as one row", async () => {
  const pg = new PGlite();
  const db = drizzle(pg);
  await migrate(db, { migrationsFolder: "src/db/migrations" });
  let films = 0;
  const read = { films: async () => ({ have: ++films, missing: 0, findable: 0 }), torrents: async () => full().torrents!.data! };
  await collectMedia(db as unknown as DB, NOW, true, read);
  await collectMedia(db as unknown as DB, NOW, false, read);
  assert.equal(films, 1);
  const saved = await savedMedia(pg as never);
  assert.deepEqual([saved!.at, saved!.data.films!.data!.have, saved!.data.torrents!.data!.sharing], [at, 1, 32]);
});
