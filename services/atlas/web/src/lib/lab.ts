// Wording for the Hardware, Network, Data, Media and Compliance pages, and what search finds on
// them. No UI, so test/lab.test.ts can check it.
import type { Compliance, Data, Disk, Hardware, Network, Rule, Server, Site } from "./api.ts";
import { timeOf } from "./home.ts";

const AT = { timeZone: "Australia/Adelaide" } as const;
const day = new Intl.DateTimeFormat("en-AU", { ...AT, day: "numeric", month: "short" });
const weekday = new Intl.DateTimeFormat("en-AU", { ...AT, weekday: "short" });
/** A point on a chart: "3:10pm", or "20 Dec" on long ones. */
export const chartTime = (ms: number, byDay?: boolean) => (byDay ? day.format(ms) : timeOf(new Date(ms).toISOString()));
/** "2:33pm" today, "Fri 2:33pm" before that, "20 Dec" past a week. */
export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (day.format(d) === day.format(now)) return timeOf(iso);
  return now.getTime() - d.getTime() < 6 * 86_400_000 ? `${weekday.format(d)} ${timeOf(iso)}` : day.format(d);
}

/** "2027-06-21" -> "21 Jun 2027". */
export const dateText = (ymd: string) => new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${ymd}T00:00:00Z`));
export const REACH: Record<string, string> = { internet: "The internet, through Cloudflare", lan: "The home network", cluster: "Only other apps" };
export const ruleState = (r: Rule) => (r.fail ? `${r.fail} to fix` : r.error ? "Not checked" : r.pass ? `${r.pass.toLocaleString("en-AU")} pass` : "Nothing to check");

export function siteText(s: Site): string {
  const n = (v: number, one: string, many: string) => `${v.toLocaleString("en-AU")} ${v === 1 ? one : many}`;
  return s.use?.searches ? `${s.kind}. ${n(s.use.searches, "search", "searches")}, ${s.use.failed ? `${s.use.failed.toLocaleString("en-AU")} failed` : "none failed"}, ${n(s.use.downloads, "download", "downloads")}` : `${s.kind}. No searches`;
}

export const terabytes = (b: number) => `${(b / 1e12).toFixed(1)} TB`;
export const sizeText = (b: number) => (b >= 1e12 ? terabytes(b) : b >= 1e10 ? `${Math.round(b / 1e9)} GB` : `${(b / 1e9).toFixed(1)} GB`);
/** "7 disks, all healthy, 33 to 40°C" */
export function nasDisksText(disks: { healthy: boolean; temperature: number | null }[]): string {
  const bad = disks.filter((d) => !d.healthy).length;
  const heat = disks.flatMap((d) => d.temperature ?? []);
  const [lo, hi] = [Math.min(...heat), Math.max(...heat)];
  return [`${disks.length} disks`, bad ? `${bad} with a problem` : "all healthy", heat.length > 0 && (lo === hi ? `${lo}°C` : `${lo} to ${hi}°C`)].filter(Boolean).join(", ");
}
export const leftText = (months: number) => (months < 1 ? "Less than a month left" : months < 18 ? `About ${months} ${months === 1 ? "month" : "months"} left` : `About ${Math.round(months / 12)} years left`);
export const diskTitle = (d: Disk) => `${d.node} ${d.kind.toLowerCase()}`;
export const serverText = (s: Server) => [s.cpu !== null && `CPU ${s.cpu}%`, s.temperature !== null && `${s.temperature}°C`].filter(Boolean).join(", ") || "Server";

export interface Found {
  key: string;
  label: string;
  kind: string;
  type: "server" | "disk" | "gear" | "database" | "wifi" | "rule";
  to: "/hardware" | "/network" | "/data" | "/compliance";
  open: string;
}

/** Servers, disks, devices, access points, databases and rules with the word in their name. */
export function searchLab(word: string, lab: { hardware?: Hardware; network?: Network; data?: Data; compliance?: Compliance }): Found[] {
  const q = word.toLowerCase();
  if (!q) return [];
  const all: Found[] = [
    ...(lab.hardware?.servers ?? []).map((s): Found => ({ key: `s:${s.name}`, label: s.name, kind: serverText(s), type: "server", to: "/hardware", open: `server-${s.name}` })),
    ...(lab.data?.databases ?? []).map((d): Found => ({ key: `d:${d.id}`, label: `${d.name} database`, kind: d.sizeText ?? "", type: "database", to: "/data", open: `db-${d.id}` })),
    ...(lab.hardware?.gear ?? []).filter((g) => g.facts.length).map((g): Found => ({ key: `g:${g.name}`, label: g.name, kind: g.about, type: "gear", to: "/hardware", open: `gear-${g.name}` })),
    ...(lab.network?.wifi ?? []).map((a): Found => ({ key: `w:${a.name}`, label: `${a.name} access point`, kind: a.online ? "Online" : a.online === false ? "Offline" : "", type: "wifi", to: "/network", open: `wifi-${a.name}` })),
    ...(lab.hardware?.disks ?? []).map((d): Found => ({ key: `k:${d.id}`, label: d.model, kind: diskTitle(d), type: "disk", to: "/hardware", open: `disk-${d.id}` })),
    ...(lab.compliance?.rules ?? []).map((r): Found => ({ key: `r:${r.id}`, label: r.name, kind: r.code ? `Rule ${r.code}` : "Rule", type: "rule", to: "/compliance", open: `rule-${r.id}` })),
  ];
  return all.filter((f) => `${f.label} ${f.type === "disk" || f.type === "rule" ? f.kind : ""}`.toLowerCase().includes(q)).slice(0, 8);
}
