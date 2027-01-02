// The NAS's own numbers, for the Hardware page: every shared folder and how
// full it is, and the health of its disks. The cluster mounts only some of the
// folders, so the NAS itself is asked, with the login Homepage uses.
//
// Only reads. The one POST is the sign-in; the network policy allows exactly
// these four requests. The password goes in the body and the session in a
// header, never in an address, so an error text can't contain one.
import { eq } from "drizzle-orm";
import { sourceSnapshots } from "../db/schema.ts";
import type { DB } from "./apply.ts";

export const NAS = "nas";

export interface Share {
  name: string;
  /** Bytes. */
  used: number;
  /** The most it may hold; null without a limit of its own. */
  limit: number | null;
}
export interface NasDisk {
  name: string;
  healthy: boolean;
  temperature: number | null;
}
export interface Nas {
  shares: Share[];
  /** Everything together; null when the NAS didn't say. */
  space: { used: number; total: number } | null;
  /** False when the NAS calls its storage anything but normal. */
  healthy: boolean;
  disks: NasDisk[];
}
/** `ok` is false when the last try failed; the data, if any, is then the last copy. */
export interface NasCopy {
  ok: boolean;
  at: string | null;
  data: Nas | null;
}

type Env = Record<string, string | undefined>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

interface ShareList {
  /** Sizes in MiB. A limit of 0 is no limit. */
  shares: { name: string; quota_value?: number; share_quota_used?: number }[];
}
interface Storage {
  disks?: { name: string; status?: string; smart_status?: string; temp?: number }[];
  volumes?: { status?: string; size?: { total?: string; used?: string } }[];
}
const MIB = 1024 * 1024;

export function toNas(list: ShareList, storage: Storage): Nas {
  const volumes = storage.volumes ?? [];
  const sum = (k: "total" | "used") => volumes.reduce((n, v) => n + Number(v.size?.[k]), 0);
  const [used, total] = [sum("used"), sum("total")];
  return {
    shares: list.shares
      .map((s): Share => {
        if (typeof s.share_quota_used !== "number") throw new Error("the NAS gave no size for a shared folder");
        return { name: s.name, used: Math.round(s.share_quota_used * MIB), limit: s.quota_value ? s.quota_value * MIB : null };
      })
      .sort((a, b) => b.used - a.used),
    space: total > 0 && Number.isFinite(used) ? { used, total } : null,
    healthy: volumes.length > 0 && volumes.every((v) => v.status === "normal"),
    disks: (storage.disks ?? []).map((d) => ({ name: d.name, healthy: d.status === "normal" && d.smart_status === "normal", temperature: d.temp && d.temp > 0 ? d.temp : null })),
  };
}

/** Synology's commonest sign-in refusals. */
const REFUSED: Record<number, string> = { 400: "wrong name or password", 401: "the account is off", 402: "the account may not sign in", 403: "it wants a second sign-in step", 407: "this address is blocked" };

/** Null without a login. */
export function nasReader(env: Env, fetcher: Fetch = fetch): (() => Promise<Nas>) | null {
  const { NAS_URL, NAS_USER, NAS_PASSWORD } = env;
  if (!NAS_URL || !NAS_USER || !NAS_PASSWORD) return null;
  const ask = async <T>(what: string, query: string, init: RequestInit = {}): Promise<T> => {
    const r = await fetcher(`${NAS_URL}/webapi/entry.cgi?${query}`, { ...init, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status} for the ${what}`);
    const a = (await r.json()) as { success: boolean; data: T; error?: { code?: number } };
    if (!a.success) throw new Error(`the NAS refused the ${what}: ${REFUSED[a.error?.code ?? 0] ?? `code ${a.error?.code}`}`);
    return a.data;
  };
  return async () => {
    const { sid } = await ask<{ sid: string }>("sign-in", "api=SYNO.API.Auth&version=6&method=login&session=atlas&format=sid", { method: "POST", body: new URLSearchParams({ account: NAS_USER, passwd: NAS_PASSWORD }) });
    const headers = { Cookie: `id=${sid}` };
    try {
      const [shares, storage] = await Promise.all([
        ask<ShareList>("shared folders", "api=SYNO.Core.Share&version=1&method=list&shareType=all&additional=%5B%22share_quota%22%5D", { headers }),
        ask<Storage>("storage", "api=SYNO.Storage.CGI.Storage&version=1&method=load_info", { headers }),
      ]);
      return toNas(shares, storage);
    } finally {
      // Left open, sessions would pile up until they expire.
      await ask("sign-out", "api=SYNO.API.Auth&version=6&method=logout&session=atlas", { headers }).catch(() => undefined);
    }
  };
}

/** Reads the NAS and saves it. A failed read keeps the last copy, marked as not ok. */
export async function collectNas(db: DB, now: Date, read: () => Promise<Nas>) {
  const [row] = await db.select().from(sourceSnapshots).where(eq(sourceSnapshots.name, NAS));
  const before = row?.data as NasCopy | undefined;
  let data: NasCopy;
  let error: string | null = null;
  try {
    data = { ok: true, at: now.toISOString(), data: await read() };
  } catch (e) {
    data = { ok: false, at: before?.at ?? null, data: before?.data ?? null };
    const cause = e instanceof Error && e.cause ? ` (${String(e.cause)})` : "";
    error = (String(e) + cause).slice(0, 200);
  }
  await db
    .insert(sourceSnapshots)
    .values({ name: NAS, data, fetchedAt: now })
    .onConflictDoUpdate({ target: sourceSnapshots.name, set: { data, fetchedAt: now } });
  return { shares: data.data?.shares.length ?? 0, error };
}
