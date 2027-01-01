// The start page's rules without any UI, so test/home.test.ts can check them.
import type { Home, HomeApp } from "./api.ts";

export function headline(h: Home): string {
  const n = h.attention.length;
  return n === 0 ? "All good" : n === 1 ? "1 thing needs a look" : `${n} things need a look`;
}

const starts = (s: string, q: string) => Number(s.toLowerCase().startsWith(q));

/** With no word: the favourites. Names that start with the word come first. */
export function searchAll<P extends { label: string }>(word: string, h: Home | undefined, pages: P[]) {
  const q = word.toLowerCase();
  const has = (s: string) => s.toLowerCase().includes(q);
  const apps = h?.apps ?? [];
  if (!q) return { apps: favourites(apps), pages: [] as P[], nodes: [] as Home["nodes"] };
  return {
    apps: apps.filter((a) => has(a.name) || has(a.about)).sort((a, b) => starts(b.name, q) - starts(a.name, q)).slice(0, 8),
    pages: pages.filter((p) => has(p.label)),
    nodes: (h?.nodes ?? []).filter((n) => has(n.name)),
  };
}

export const favourites = (apps: HomeApp[]) => apps.filter((a) => a.favourite);

/** The app's logs of the last hour, in Grafana. */
export function logsUrl(workload: string): string {
  const [namespace, , name] = workload.split("/");
  const expr = `{namespace="${namespace}", pod=~"${name}-.+"}`;
  const panes = { a: { datasource: "loki", queries: [{ refId: "A", datasource: { type: "loki", uid: "loki" }, expr }], range: { from: "now-1h", to: "now" } } };
  return `https://grafana.jupitertech.net/explore?${new URLSearchParams({ schemaVersion: "1", orgId: "1", panes: JSON.stringify(panes) })}`;
}

const clock = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Adelaide", hour: "numeric", minute: "2-digit", hour12: true });
/** "1:41am", always Adelaide time. */
export const timeOf = (iso: string) => clock.format(new Date(iso)).replace(/\s/g, "").toLowerCase();
