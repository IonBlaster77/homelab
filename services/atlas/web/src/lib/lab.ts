// Wording for the Hardware, Network and Data pages, and what search finds on
// them. No UI, so test/lab.test.ts can check it.
import type { Data, Disk, Hardware, Network, Server } from "./api.ts";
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

export const terabytes = (b: number) => `${(b / 1e12).toFixed(1)} TB`;
export const leftText = (months: number) => (months < 1 ? "Less than a month left" : months < 18 ? `About ${months} ${months === 1 ? "month" : "months"} left` : `About ${Math.round(months / 12)} years left`);
export const diskTitle = (d: Disk) => `${d.node} ${d.kind.toLowerCase()}`;
export const serverText = (s: Server) => [s.cpu !== null && `CPU ${s.cpu}%`, s.temperature !== null && `${s.temperature}°C`].filter(Boolean).join(", ") || "Server";

export interface Found {
  key: string;
  label: string;
  kind: string;
  type: "server" | "disk" | "gear" | "database" | "wifi";
  to: "/hardware" | "/network" | "/data";
  open: string;
}

/** Servers, disks, devices, access points and databases with the word in their name. */
export function searchLab(word: string, lab: { hardware?: Hardware; network?: Network; data?: Data }): Found[] {
  const q = word.toLowerCase();
  if (!q) return [];
  const all: Found[] = [
    ...(lab.hardware?.servers ?? []).map((s): Found => ({ key: `s:${s.name}`, label: s.name, kind: serverText(s), type: "server", to: "/hardware", open: `server-${s.name}` })),
    ...(lab.data?.databases ?? []).map((d): Found => ({ key: `d:${d.id}`, label: `${d.name} database`, kind: d.sizeText ?? "", type: "database", to: "/data", open: `db-${d.id}` })),
    ...(lab.hardware?.gear ?? []).filter((g) => g.facts.length).map((g): Found => ({ key: `g:${g.name}`, label: g.name, kind: g.about, type: "gear", to: "/hardware", open: `gear-${g.name}` })),
    ...(lab.network?.wifi ?? []).map((a): Found => ({ key: `w:${a.name}`, label: `${a.name} access point`, kind: a.online ? "Online" : a.online === false ? "Offline" : "", type: "wifi", to: "/network", open: `wifi-${a.name}` })),
    ...(lab.hardware?.disks ?? []).map((d): Found => ({ key: `k:${d.id}`, label: d.model, kind: diskTitle(d), type: "disk", to: "/hardware", open: `disk-${d.id}` })),
  ];
  return all.filter((f) => `${f.label} ${f.type === "disk" ? f.kind : ""}`.toLowerCase().includes(q)).slice(0, 8);
}
