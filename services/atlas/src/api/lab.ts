// What the Hardware, Network, Data, Media and Compliance pages share: reading a set of queries,
// the saved history, and plain wording for numbers.
//
// Rule for all of them: a query that failed is absent, and the page says which
// part is missing. Nothing missing is ever shown as healthy.
import type { Pool } from "pg";
import { HISTORY, type History } from "../collector/history.ts";
import type { Sample } from "../collector/prom.ts";
import type { AppEntry } from "./start-page.ts";

export type Tone = "ok" | "warn" | "bad" | "off";
export type Rows<Q> = { [K in keyof Q]?: Sample[] };

/** One line at the top of a page. `open` is the detail it leads to. */
export interface Notice {
  tone: Tone;
  kind: "disk" | "power" | "heat" | "wifi" | "down" | "missing" | "restore" | "spread" | "backup" | "full" | "volume" | "database" | "secret" | "rule" | "waiting" | "key";
  title: string;
  text: string;
  open: string | null;
}

export const num = (s: Sample) => Number(s.value[1]);
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;
export const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
export const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const host = (instance: string | undefined) => (instance ?? "").split(":")[0]!;

/** Values by one label. */
export const by = (rows: Sample[] | undefined, label: string) => new Map((rows ?? []).map((s) => [label === "instance" ? host(s.metric.instance) : (s.metric[label] ?? ""), num(s)]));
export const only = (rows: Sample[] | undefined) => (rows?.[0] && Number.isFinite(num(rows[0])) ? num(rows[0]) : null);
export const round = (v: number | undefined | null) => (v === undefined || v === null || !Number.isFinite(v) ? null : Math.round(v));

export async function readQueries<Q extends Record<string, string>>(queries: Q, read: (expr: string) => Promise<Sample[]>): Promise<{ rows: Rows<Q>; failed: string[] }> {
  const rows: Rows<Q> = {};
  const failed: string[] = [];
  await Promise.all(
    (Object.keys(queries) as (keyof Q & string)[]).map(async (k) => {
      try {
        rows[k] = await read(queries[k]!);
      } catch (e) {
        failed.push(`${k}: ${String(e).slice(0, 200)}`);
      }
    }),
  );
  return { rows, failed };
}

/** Parts that could not be read, as one notice. */
export function missingNotice(queries: object, rows: object): Notice[] {
  const all = Object.keys(queries);
  const missing = all.filter((k) => !(rows as Record<string, unknown>)[k]);
  if (!missing.length) return [];
  return [{ tone: missing.length === all.length ? "bad" : "warn", kind: "missing", title: missing.length === all.length ? "Prometheus is not answering" : "Some numbers are missing", text: missing.length === all.length ? "This page is empty until it is back." : `${missing.length} of ${all.length} questions to Prometheus failed, so parts of this page are incomplete.`, open: null }];
}

export interface SavedHistory {
  data: History;
  at: string;
}
/** Null until the collector has written it. */
export async function savedHistory(pool: Pick<Pool, "query">): Promise<SavedHistory | null> {
  const { rows } = await pool.query(`select data, fetched_at from source_snapshots where name = '${HISTORY}'`);
  return rows[0] ? { data: rows[0].data as History, at: new Date(rows[0].fetched_at).toISOString() } : null;
}

/** The start page's entry for something in the cluster, by name or workload. */
export function appFor(apps: AppEntry[], slug: string): AppEntry | undefined {
  const s = slug.toLowerCase();
  return apps.find((a) => a.name.toLowerCase().replaceAll(" ", "-") === s) ?? apps.find((a) => a.workload?.split("/")[2] === s) ?? apps.find((a) => a.workload?.split("/")[0] === s);
}
export const iconOf = (a: AppEntry | undefined) => (a && !a.icon.startsWith("lucide:") ? a.icon : null);
