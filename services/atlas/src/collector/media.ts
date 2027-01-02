// The media apps' own numbers, for the Media page: what is downloading, what
// is queued or stuck, what is missing, and the search sites. Read with the
// same logins Homepage uses, by the collector only (the web pods never see
// them), and saved as one row (source_snapshots, "media").
//
// Only reads. The one POST is qBittorrent's sign-in; the network policy allows
// exactly these requests and nothing else of the apps. Passwords and keys go
// in headers, never in addresses, so an error text can't contain one.
import { eq } from "drizzle-orm";
import { sourceSnapshots } from "../db/schema.ts";
import type { DB } from "./apply.ts";

export const MEDIA = "media";
const DAY = 86_400_000;

export interface Nzbget {
  /** Bytes per second. */
  rate: number;
  left: number;
  unpacking: number;
  paused: boolean;
  today: number;
  month: number;
}
export interface Torrents {
  rate: number;
  left: number;
  unfinished: number;
  sharing: number;
  failed: number;
}
export interface Queue {
  total: number;
  /** Names of what is queued, each once. */
  names: string[];
  stuck: { title: string; why: string }[];
}
export interface Site {
  name: string;
  on: boolean;
  kind: string;
  /** The last 30 days; null when it was not used. */
  use: { searches: number; failed: number; downloads: number; ms: number } | null;
}
/** One thing being watched or listened to in Jellyfin. */
export interface Playing {
  title: string;
  /** The episode's name, or the artist. */
  part: string;
  who: string;
  device: string;
  paused: boolean;
  /** Seconds; null for live TV and the like. */
  position: number | null;
  length: number | null;
  /** What Jellyfin has to convert for the player; nothing when it plays as it is. */
  converting: "video" | "sound" | null;
}
interface Parts {
  playing: Playing[];
  nzbget: Nzbget;
  torrents: Torrents;
  episodeQueue: Queue;
  filmQueue: Queue;
  films: { have: number; missing: number; findable: number };
  series: { count: number; missing: number };
  subtitles: { films: number; episodes: number };
  sites: Site[];
}
export type PartName = keyof Parts;
/** `ok` is false when the last try failed; the data, if any, is then the last copy. */
export type MediaCopy = { [K in PartName]?: { ok: boolean; at: string | null; data: Parts[K] | null } };

/** These change by the minute; the rest is read less often. */
export const LIVE: readonly PartName[] = ["playing", "nzbget", "torrents", "episodeQueue", "filmQueue"];

type Env = Record<string, string | undefined>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const mb = (n: number | undefined) => (n ?? 0) * 1024 * 1024;

export function toNzbget(s: { DownloadRate?: number; RemainingSizeMB?: number; PostJobCount?: number; DownloadPaused?: boolean; DaySizeMB?: number; MonthSizeMB?: number }): Nzbget {
  return { rate: s.DownloadRate ?? 0, left: mb(s.RemainingSizeMB), unpacking: s.PostJobCount ?? 0, paused: !!s.DownloadPaused, today: mb(s.DaySizeMB), month: mb(s.MonthSizeMB) };
}

export function toTorrents(list: { state: string; dlspeed: number; amount_left: number; progress: number }[]): Torrents {
  const open = list.filter((t) => t.progress < 1);
  return {
    rate: list.reduce((n, t) => n + t.dlspeed, 0),
    left: open.reduce((n, t) => n + t.amount_left, 0),
    unfinished: open.length,
    sharing: list.filter((t) => ["uploading", "stalledUP", "forcedUP", "queuedUP"].includes(t.state)).length,
    failed: list.filter((t) => t.state === "error" || t.state === "missingFiles").length,
  };
}

interface JellyfinSession {
  UserName?: string;
  DeviceName?: string;
  Client?: string;
  NowPlayingItem?: { Name?: string; Type?: string; SeriesName?: string; ParentIndexNumber?: number; IndexNumber?: number; ProductionYear?: number; RunTimeTicks?: number; AlbumArtist?: string };
  PlayState?: { PositionTicks?: number; IsPaused?: boolean; PlayMethod?: string };
  TranscodingInfo?: { IsVideoDirect?: boolean; IsAudioDirect?: boolean } | null;
}
/** Takes the few fields the page shows: a session also holds addresses and file paths. */
export function toPlaying(sessions: JellyfinSession[]): Playing[] {
  const seconds = (ticks?: number) => (ticks ? Math.round(ticks / 1e7) : null);
  return sessions.flatMap((s): Playing[] => {
    const i = s.NowPlayingItem;
    if (!i) return [];
    const number = [i.ParentIndexNumber !== undefined && `S${i.ParentIndexNumber}`, i.IndexNumber !== undefined && `E${i.IndexNumber}`].filter(Boolean).join(" ");
    const name = i.Name ?? "Unknown";
    const length = seconds(i.RunTimeTicks);
    const t = s.PlayState?.PlayMethod === "Transcode" ? s.TranscodingInfo : null;
    return [{
      title: i.SeriesName ? [i.SeriesName, number].filter(Boolean).join(", ") : i.Type === "Movie" && i.ProductionYear ? `${name} (${i.ProductionYear})` : name,
      part: i.SeriesName ? name : (i.AlbumArtist ?? ""),
      who: s.UserName ?? "Someone",
      device: s.DeviceName || s.Client || "an unknown device",
      paused: !!s.PlayState?.IsPaused,
      position: length === null ? null : (seconds(s.PlayState?.PositionTicks) ?? 0),
      length,
      converting: !t ? null : t.IsVideoDirect === false ? "video" : t.IsAudioDirect === false ? "sound" : null,
    }];
  });
}

interface QueueRecord {
  title?: string;
  downloadId?: string;
  trackedDownloadStatus?: string;
  errorMessage?: string;
  statusMessages?: { title?: string; messages?: string[] }[];
  series?: { title: string };
  movie?: { title: string };
}
/** Sonarr's and Radarr's commonest messages in plain words; others as they are. */
export function plainReason(said: string[]): string {
  // Fake releases: a "video" that is a program.
  if (said.some((m) => /\.(exe|scr|bat|cmd|com|msi|lnk|js|vbs|ps1)\b/i.test(m))) return "It holds a program instead of a video. Don't open it; delete it.";
  const first = said[0];
  if (!first) return "No reason given";
  if (first === "Sample") return "Only a short sample was found, not the whole video";
  if (first.startsWith("PAR Status:")) return "NZBGet reported a problem after the download";
  return first.slice(0, 200);
}
export function toQueue(q: { totalRecords: number; records: QueueRecord[] }): Queue {
  const nameOf = (r: QueueRecord) => r.series?.title ?? r.movie?.title ?? r.title ?? "Unknown";
  // A whole season is one download with a record per episode.
  const stuck = new Map<string, { title: string; why: string }>();
  for (const r of q.records) {
    if (r.trackedDownloadStatus !== "warning" && r.trackedDownloadStatus !== "error") continue;
    const said = [r.errorMessage ?? "", ...(r.statusMessages ?? []).flatMap((m) => m.messages ?? [])].filter(Boolean);
    stuck.set(r.downloadId ?? r.title ?? "", { title: nameOf(r), why: plainReason(said) });
  }
  return { total: q.totalRecords, names: [...new Set(q.records.map(nameOf))], stuck: [...stuck.values()] };
}

export function toFilms(movies: { monitored: boolean; hasFile: boolean; isAvailable: boolean }[]): Parts["films"] {
  const missing = movies.filter((m) => m.monitored && !m.hasFile);
  return { have: movies.filter((m) => m.hasFile).length, missing: missing.length, findable: missing.filter((m) => m.isAvailable).length };
}

interface IndexerStat {
  indexerId: number;
  averageResponseTime: number;
  numberOfQueries: number;
  numberOfFailedQueries: number;
  numberOfGrabs: number;
}
/** Takes the few fields the page shows: Prowlarr's answer also holds the sites' own keys. */
export function toSites(indexers: { id: number; name: string; enable: boolean; protocol: string }[], stats: { indexers?: IndexerStat[] }): Site[] {
  const use = new Map((stats.indexers ?? []).map((s) => [s.indexerId, s]));
  return indexers
    .map((i): Site => {
      const s = use.get(i.id);
      return { name: i.name, on: i.enable, kind: i.protocol === "usenet" ? "Usenet" : "Torrents", use: s ? { searches: s.numberOfQueries, failed: s.numberOfFailedQueries, downloads: s.numberOfGrabs, ms: s.averageResponseTime } : null };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** How to read each part, for the apps there is a login for. */
export function readers(env: Env, now: Date, go: Fetch = fetch): { [K in PartName]?: () => Promise<Parts[K]> } {
  const base = (app: string, port: number) => env[`${app.toUpperCase()}_URL`] ?? `http://${app}.media.svc:${port}`;
  const ask = async (url: string, init: RequestInit = {}) => {
    const res = await go(url, { ...init, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).pathname}`);
    return res;
  };
  const json = async <T>(url: string, headers: Record<string, string>) => (await ask(url, { headers })).json() as Promise<T>;
  const out: { [K in PartName]?: () => Promise<Parts[K]> } = {};

  if (env.JELLYFIN_KEY) {
    const auth = { Authorization: `MediaBrowser Token="${env.JELLYFIN_KEY}"` };
    out.playing = async () => toPlaying(await json(`${base("jellyfin", 8096)}/Sessions`, auth));
  }
  if (env.NZBGET_USER && env.NZBGET_PASSWORD) {
    const auth = { Authorization: `Basic ${Buffer.from(`${env.NZBGET_USER}:${env.NZBGET_PASSWORD}`).toString("base64")}` };
    out.nzbget = async () => toNzbget((await json<{ result: Parameters<typeof toNzbget>[0] }>(`${base("nzbget", 6789)}/jsonrpc/status`, auth)).result);
  }
  if (env.QBIT_USER && env.QBIT_PASSWORD) {
    const at = base("qbittorrent", 8080);
    out.torrents = async () => {
      const login = await ask(`${at}/api/v2/auth/login`, { method: "POST", body: new URLSearchParams({ username: env.QBIT_USER!, password: env.QBIT_PASSWORD! }) });
      const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
      // A wrong password still answers 200 on some versions, without a cookie.
      if (!cookie) throw new Error("qBittorrent refused the sign-in");
      return toTorrents(await json(`${at}/api/v2/torrents/info`, { Cookie: cookie }));
    };
  }
  if (env.SONARR_KEY) {
    const at = base("sonarr", 8989);
    const key = { "X-Api-Key": env.SONARR_KEY };
    out.episodeQueue = async () => toQueue(await json(`${at}/api/v3/queue?page=1&pageSize=100&includeSeries=true`, key));
    out.series = async () => {
      const [all, missing] = await Promise.all([json<unknown[]>(`${at}/api/v3/series`, key), json<{ totalRecords: number }>(`${at}/api/v3/wanted/missing?page=1&pageSize=1&monitored=true`, key)]);
      return { count: all.length, missing: missing.totalRecords };
    };
  }
  if (env.RADARR_KEY) {
    const at = base("radarr", 7878);
    const key = { "X-Api-Key": env.RADARR_KEY };
    out.filmQueue = async () => toQueue(await json(`${at}/api/v3/queue?page=1&pageSize=100&includeMovie=true`, key));
    out.films = async () => toFilms(await json(`${at}/api/v3/movie`, key));
  }
  if (env.BAZARR_KEY) {
    const at = base("bazarr", 6767);
    const key = { "X-API-KEY": env.BAZARR_KEY };
    out.subtitles = async () => {
      const [films, episodes] = await Promise.all(["movies", "episodes"].map((k) => json<{ total: number }>(`${at}/api/${k}/wanted?start=0&length=1`, key)));
      return { films: films!.total, episodes: episodes!.total };
    };
  }
  if (env.PROWLARR_KEY) {
    const at = base("prowlarr", 9696);
    const key = { "X-Api-Key": env.PROWLARR_KEY };
    const since = new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 10);
    out.sites = async () => {
      const [indexers, stats] = await Promise.all([json<Parameters<typeof toSites>[0]>(`${at}/api/v1/indexer`, key), json<Parameters<typeof toSites>[1]>(`${at}/api/v1/indexerstats?startDate=${since}`, key)]);
      return toSites(indexers, stats);
    };
  }
  return out;
}

/** Reads what is due. A part that fails keeps its last copy, marked as not ok. */
export async function readMedia(before: MediaCopy, now: Date, everything: boolean, read = readers(process.env, now)) {
  const data: Record<string, unknown> = { ...before };
  const errors: string[] = [];
  await Promise.all(
    (Object.keys(read) as PartName[])
      .filter((p) => everything || LIVE.includes(p) || !before[p]?.ok)
      .map(async (p) => {
        try {
          data[p] = { ok: true, at: now.toISOString(), data: await read[p]!() };
        } catch (e) {
          data[p] = { ok: false, at: before[p]?.at ?? null, data: before[p]?.data ?? null };
          const cause = e instanceof Error && e.cause ? ` (${String(e.cause)})` : "";
          errors.push(`${p}: ${(String(e) + cause).slice(0, 200)}`);
        }
      }),
  );
  return { data: data as MediaCopy, errors };
}

/** True when there is a login for at least one app. */
export const mediaWanted = (env: Env) => Object.keys(readers(env, new Date())).length > 0;

export async function collectMedia(db: DB, now: Date, everything: boolean, read = readers(process.env, now)) {
  const [row] = await db.select().from(sourceSnapshots).where(eq(sourceSnapshots.name, MEDIA));
  const { data, errors } = await readMedia((row?.data as MediaCopy | undefined) ?? {}, now, everything, read);
  await db
    .insert(sourceSnapshots)
    .values({ name: MEDIA, data, fetchedAt: now })
    .onConflictDoUpdate({ target: sourceSnapshots.name, set: { data, fetchedAt: now } });
  return { parts: Object.keys(data).length, errors };
}
