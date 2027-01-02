// The few lines the Hardware, Network and Compliance pages draw, read from Prometheus on
// every run and saved as one row (source_snapshots, "history"). The web pods
// may only ask Prometheus for current values (networkpolicy.yaml), so the
// collector asks for the past. Prometheus keeps the real history; this is a
// copy, replaced each time.
import { eq } from "drizzle-orm";
import { sourceSnapshots } from "../db/schema.ts";
import type { DB } from "./apply.ts";
import { queryRange, type Series } from "./prom.ts";

export const HISTORY = "history";
const DAY = 86_400;

/** [unix seconds, value] */
export type Point = [number, number];
interface Line {
  expr: string;
  /** What tells its lines apart; joined with a space when there are two. */
  by: string[];
  days: number;
  step: number;
  digits: number;
}

export const LINES = {
  cpu: { expr: '100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[30m])))', by: ["instance"], days: 1, step: 1800, digits: 0 },
  memory: { expr: "max by (instance) (100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))", by: ["instance"], days: 1, step: 1800, digits: 0 },
  temperature: { expr: 'max by (instance) (node_hwmon_temp_celsius{chip=~".*coretemp.*"})', by: ["instance"], days: 1, step: 1800, digits: 0 },
  // Megabits per second on the internet connection.
  down: { expr: 'sum(8 * rate(routeros_interface_rx_bytes_total{device="router",interface=~".*PPPoE"}[20m])) / 1e6', by: [], days: 1, step: 1200, digits: 2 },
  up: { expr: 'sum(8 * rate(routeros_interface_tx_bytes_total{device="router",interface=~".*PPPoE"}[20m])) / 1e6', by: [], days: 1, step: 1200, digits: 2 },
  // Percent_Lifetime_Remain's raw value is the part used, despite its name.
  wear: { expr: 'max by (node, disk) (longhorn_disk_health_attribute_raw{attribute=~"PercentageUsed|Percent_Lifetime_Remain"})', by: ["node", "disk"], days: 60, step: DAY, digits: 0 },
  // NVMe counts writes in units of 512,000 bytes; here in GB.
  written: { expr: 'max by (node, disk) (longhorn_disk_health_attribute_raw{attribute="DataUnitsWritten"}) * 512000 / 1e9', by: ["node", "disk"], days: 15, step: DAY, digits: 1 },
  // Share of Kyverno checks that pass. Starts when Atlas first counted them.
  compliance: {
    expr: '100 * sum(max by (policy) (atlas_policy_workloads{result="pass"})) / sum(max by (policy, result) (atlas_policy_workloads{result=~"pass|fail"}))',
    by: [],
    days: 30,
    step: DAY / 2,
    digits: 2,
  },
} as const satisfies Record<string, Line>;
type LineName = keyof typeof LINES;

/** Per line, its points by key ("" when there is only one). */
export type History = Partial<Record<LineName, Record<string, Point[]>>>;

export function toLines(series: Series[], by: readonly string[], digits: number): Record<string, Point[]> {
  const out: Record<string, Point[]> = {};
  for (const s of series) {
    const key = by.map((l) => (l === "instance" ? (s.metric[l] ?? "").split(":")[0]! : (s.metric[l] ?? ""))).join(" ");
    out[key] = s.values.map(([t, v]): Point => [t, Number(Number(v).toFixed(digits))]).filter((p) => Number.isFinite(p[1]));
  }
  return out;
}

/** A line that can't be read keeps its last copy. Throws if none could be. */
export async function readHistory(before: History, now: Date, range = queryRange): Promise<{ data: History; errors: string[] }> {
  const data: History = { ...before };
  const errors: string[] = [];
  const names = Object.keys(LINES) as LineName[];
  for (const name of names) {
    const l: Line = LINES[name];
    const end = Math.floor(now.getTime() / 1000);
    try {
      data[name] = toLines(await range(l.expr, end - l.days * DAY, end, l.step), l.by, l.digits);
    } catch (e) {
      errors.push(`${name}: ${String(e).slice(0, 200)}`);
    }
  }
  if (errors.length === names.length) throw new Error(errors[0]);
  return { data, errors };
}

export async function collectHistory(db: DB, now: Date, range = queryRange) {
  const [row] = await db.select().from(sourceSnapshots).where(eq(sourceSnapshots.name, HISTORY));
  const { data, errors } = await readHistory((row?.data as History | undefined) ?? {}, now, range);
  await db
    .insert(sourceSnapshots)
    .values({ name: HISTORY, data, fetchedAt: now })
    .onConflictDoUpdate({ target: sourceSnapshots.name, set: { data, fetchedAt: now } });
  return { lines: Object.values(data).reduce((n, l) => n + Object.keys(l).length, 0), errors };
}
