// The Media page: what is playing and downloading now, what is stuck, what the library
// misses, the search sites and the space left. The apps' numbers come from the
// collector's copy (collector/media.ts); the space comes from Prometheus.
import type { Pool } from "pg";
import { MEDIA, type MediaCopy, type PartName, type Queue, type Site } from "../collector/media.ts";
import { appFor, iconOf, list, missingNotice, only, plural, type Notice, type Rows, type Tone } from "./lab.ts";
import { bytesText } from "./network.ts";
import type { AppEntry } from "./start-page.ts";

export const MEDIA_QUERIES = {
  size: 'max(kubelet_volume_stats_capacity_bytes{persistentvolumeclaim="media-nfs"})',
  used: 'max(kubelet_volume_stats_used_bytes{persistentvolumeclaim="media-nfs"})',
} as const;
export type MediaRows = Rows<typeof MEDIA_QUERIES>;

export interface MediaApp {
  name: string;
  about: string;
  icon: string | null;
  url: string;
}
export interface Media {
  at: string;
  headline: string;
  summary: string;
  notices: Notice[];
  /** Null: Atlas has no Jellyfin key yet. */
  playing: { answers: boolean; list: { title: string; text: string; note: string; percent: number | null; value: string; tone: Tone }[] } | null;
  now: { key: string; icon: string | null; title: string; text: string; value: string; tone: Tone; open: string | null }[];
  stuck: { title: string; text: string; app: string }[];
  queued: { key: string; title: string; total: number; names: string[] }[];
  library: { title: string; value: string; text: string }[];
  space: { used: number; total: number } | null;
  sites: (Site & { often: boolean })[] | null;
  apps: MediaApp[];
}
export interface SavedMedia {
  data: MediaCopy;
  at: string;
}
export interface MediaInputs {
  rows: MediaRows;
  /** Null: never saved. Undefined: could not be read. */
  saved: SavedMedia | null | undefined;
  apps: AppEntry[];
}

const STALE = 15 * 60_000;
const APP: Record<PartName, string> = { playing: "Jellyfin", nzbget: "NZBGet", torrents: "qBittorrent", episodeQueue: "Sonarr", filmQueue: "Radarr", films: "Radarr", series: "Sonarr", subtitles: "Bazarr", sites: "Prowlarr" };
const fmt = (n: number) => n.toLocaleString("en-AU");
const speed = (bytes: number) => (bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB/s` : `${Math.max(1, Math.round(bytes / 1e3))} kB/s`);
const some = (names: string[]) => (names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : list(names));
function timeLeft(seconds: number) {
  const m = Math.ceil(seconds / 60);
  return m < 90 ? `about ${plural(m, "minute")}` : m < 2880 ? `about ${Math.round(m / 60)} hours` : `about ${Math.round(m / 1440)} days`;
}
const clock = (s: number) => {
  const two = (n: number) => String(n).padStart(2, "0");
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}:${two(s % 60)}` : `${Math.floor(m / 60)}:${two(m % 60)}:${two(s % 60)}`;
};
/** Enough searches to judge, and more than a fifth failed. */
const failsOften = (s: Site) => s.on && !!s.use && s.use.searches >= 50 && s.use.failed / s.use.searches > 0.2;

export function buildMedia(inp: MediaInputs, now = new Date()): Media {
  const { rows, saved, apps } = inp;
  const copy = saved?.data ?? {};
  const fresh = !!saved && now.getTime() - Date.parse(saved.at) < STALE;
  // A download speed from an hour ago is not "now": live parts count only when just read.
  const live = <K extends PartName>(k: K) => (fresh && copy[k]?.ok && now.getTime() - Date.parse(copy[k]!.at ?? "") < STALE ? copy[k]!.data : null) as NonNullable<NonNullable<MediaCopy[K]>["data"]> | null;
  const kept = <K extends PartName>(k: K) => (copy[k]?.data ?? null) as NonNullable<NonNullable<MediaCopy[K]>["data"]> | null;
  const icon = (name: string) => iconOf(appFor(apps, name));

  const notices: Notice[] = [];
  if (!fresh)
    notices.push({ tone: "bad", kind: "missing", title: saved ? "The media numbers are old" : "No media numbers yet", text: saved ? "Atlas has stopped reading the media apps." : saved === null ? "Atlas has not read the media apps yet." : "Atlas could not read its own copy.", open: null });
  else {
    const silent = [...new Set((Object.keys(APP) as PartName[]).filter((p) => copy[p] && !copy[p]!.ok).map((p) => APP[p]))];
    if (silent.length) notices.push({ tone: "bad", kind: "down", title: `${list(silent)} ${silent.length === 1 ? "is" : "are"} not answering`, text: `${silent.length === 1 ? "Its" : "Their"} numbers are missing, or from before.`, open: null });
  }

  const nzb = live("nzbget");
  const qb = live("torrents");
  const queues = ([["episodeQueue", "Sonarr", "episode"], ["filmQueue", "Radarr", "film"]] as const).map(([part, app, one]) => ({ part, app, one, q: live(part) as Queue | null }));
  const stuck = queues.flatMap(({ app, q }) => (q?.stuck ?? []).map((s) => ({ title: s.title, text: s.why, app })));
  if (stuck.length) notices.push({ tone: "warn", kind: "down", title: `${plural(stuck.length, "download")} ${stuck.length === 1 ? "needs" : "need"} a look`, text: some([...new Set(stuck.map((s) => s.title))]), open: "stuck" });
  if (qb?.failed) notices.push({ tone: "warn", kind: "down", title: `${plural(qb.failed, "torrent")} stopped with an error`, text: "Open qBittorrent to see why.", open: null });

  const sites = kept("sites")?.map((s) => ({ ...s, often: failsOften(s) })) ?? null;
  const others = sites?.some((s) => s.on && !s.often);
  for (const s of sites?.filter((x) => x.often) ?? [])
    notices.push({ tone: "warn", kind: "down", title: `${s.name} fails often`, text: `${Math.round((100 * s.use!.failed) / s.use!.searches)}% of its searches failed in the last 30 days.${others ? " The other sites cover for it." : ""}`, open: "sites" });
  if (sites?.length && !sites.some((s) => s.on)) notices.push({ tone: "bad", kind: "down", title: "Every search site is off", text: "Nothing new can be found.", open: "sites" });

  const size = only(rows.size);
  const used = only(rows.used);
  const space = size && used !== null ? { used, total: size } : null;
  if (space && space.used / space.total >= 0.9) notices.push({ tone: space.used / space.total >= 0.95 ? "bad" : "warn", kind: "full", title: "The NAS is nearly full", text: `${bytesText(space.total - space.used)} free.`, open: null });
  notices.push(...missingNotice(MEDIA_QUERIES, rows));

  const row = (key: string, app: string, title: string, text: string, value = "", tone: Tone = "ok", open: string | null = null): Media["now"][number] => ({ key, icon: icon(app), title, text, value, tone, open });
  const lost = (key: string, app: string, title = app) => row(key, app, title, "Not answering", "", "bad");
  const right: Media["now"] = [];
  if (nzb) right.push(row("nzbget", "NZBGet", "NZBGet", [nzb.left ? `${bytesText(nzb.left)} left` : "Nothing waiting", nzb.unpacking && `${nzb.unpacking} unpacking`].filter(Boolean).join(", "), nzb.paused ? "Paused" : nzb.rate ? speed(nzb.rate) : "Idle", nzb.paused && nzb.left ? "warn" : "ok"));
  else if (copy.nzbget) right.push(lost("nzbget", "NZBGet"));
  if (qb) right.push(row("torrents", "qBittorrent", "qBittorrent", `Sharing ${qb.sharing}, ${qb.unfinished ? `${qb.unfinished} unfinished` : "none unfinished"}`, qb.rate ? speed(qb.rate) : qb.unfinished ? "Stalled" : "Idle"));
  else if (copy.torrents) right.push(lost("torrents", "qBittorrent"));
  for (const { part, app, one, q } of queues) {
    if (q) right.push(row(part, app, q.total ? `${plural(q.total, one)} in the queue` : `No ${one}s in the queue`, q.total ? some(q.names) : app, "", "ok", q.total ? `queue-${part}` : null));
    else if (copy[part]) right.push(lost(part, app));
  }

  const streams = live("playing");
  const playing: Media["playing"] = !copy.playing
    ? null
    : {
        answers: !!streams,
        list: (streams ?? []).map((p) => ({
          title: p.title,
          text: [p.part, `${p.who} on ${p.device}`].filter(Boolean).join(" · "),
          note: [p.length !== null && `${clock(p.position ?? 0)} of ${clock(p.length)}`, p.converting ? `Jellyfin is converting the ${p.converting}` : "Plays as it is"].filter(Boolean).join(" · "),
          percent: p.length ? Math.min(100, Math.round((100 * (p.position ?? 0)) / p.length)) : null,
          value: p.paused ? "Paused" : "Playing",
          // There is no graphics card to help, so video is heavy work for the server.
          tone: p.converting === "video" ? "warn" : "ok",
        })),
      };

  const films = kept("films");
  const series = kept("series");
  const subs = kept("subtitles");
  const got = kept("nzbget");
  const library: Media["library"] = [];
  if (films) library.push({ title: "Films", value: fmt(films.have), text: films.missing ? `${fmt(films.findable)} can be found now, ${fmt(films.missing)} missing in all` : "None missing" });
  if (series) library.push({ title: "Series", value: fmt(series.count), text: series.missing ? `${plural(series.missing, "episode")} missing` : "No episodes missing" });
  if (subs) library.push({ title: "Subtitles", value: fmt(subs.films + subs.episodes), text: "missing" });
  // NZBGet counts by its own day, so an old copy would show yesterday as today.
  if (got && nzb) library.push({ title: "Downloaded", value: bytesText(got.today), text: `today, ${bytesText(got.month)} this month` });

  const rate = (nzb?.rate ?? 0) + (qb?.rate ?? 0);
  const left = (nzb?.left ?? 0) + (qb?.left ?? 0);
  const headline = !nzb && !qb ? "Downloads can't be checked" : rate >= 1000 ? `Downloading at ${speed(rate)}` : nzb?.paused && nzb.left ? "Downloads are paused" : nzb && qb ? "Nothing is downloading" : `${nzb ? "qBittorrent" : "NZBGet"} can't be checked`;
  const summary = rate >= 1000 && left ? `${bytesText(left)} left, ${timeLeft(left / rate)}.` : stuck.length ? "" : nzb && qb && !left ? "Nothing is waiting either." : "";

  return {
    at: saved?.at ?? now.toISOString(),
    headline,
    summary,
    notices,
    playing,
    now: right,
    stuck,
    queued: queues.filter((x) => x.q?.total).map((x) => ({ key: `queue-${x.part}`, title: `${plural(x.q!.total, x.one)} in the queue`, total: x.q!.total, names: x.q!.names })),
    library,
    space,
    sites,
    apps: ["Jellyfin", "Seerr", "Sonarr", "Radarr", "Bazarr"].flatMap((n) => apps.filter((a) => a.name === n)).map((a) => ({ name: a.name, about: a.about, icon: iconOf(a), url: a.url })),
  };
}

/** Null until the collector has written it. */
export async function savedMedia(pool: Pick<Pool, "query">): Promise<SavedMedia | null> {
  const { rows } = await pool.query(`select data, fetched_at from source_snapshots where name = '${MEDIA}'`);
  return rows[0] ? { data: rows[0].data as MediaCopy, at: new Date(rows[0].fetched_at).toISOString() } : null;
}
