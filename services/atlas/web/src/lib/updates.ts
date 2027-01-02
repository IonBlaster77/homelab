// The Updates page's wording without any UI, so test/updates.test.ts can check it.
import type { Updates } from "./api.ts";

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const HOUR = 3_600_000;

export function updatesHeadline(u: Updates): string {
  if (u.databaseDown) return "Updates can't be read";
  if (!u.github) return "No updates read yet";
  if (u.updates.length === 0) return "Everything is up to date";
  return u.counts.ready ? many(u.counts.ready, "update ready to merge", "updates ready to merge") : "Nothing is ready to merge";
}

export function updatesSummary(u: Updates): string {
  const c = u.counts;
  const parts = [c.work && many(c.work, "needs work first", "need work first"), c.checking && many(c.checking, "is still being checked", "are still being checked"), c.waiting && many(c.waiting, "is waiting upstream", "are waiting upstream")].filter((x): x is string => !!x);
  return parts.length ? `${parts.join(", ")}.` : "";
}

/** Above an hour old, the page says so: the collector reads every 10 minutes. */
export const isOld = (u: Updates) => u.github !== null && Date.parse(u.at) - Date.parse(u.github) > HOUR;

const dayFormat = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Adelaide", day: "numeric", month: "short", year: "numeric" });
export const dayOf = (iso: string) => dayFormat.format(new Date(iso));
const whenFormat = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Adelaide", weekday: "short", hour: "numeric", minute: "2-digit", hour12: true });
/** "Sat 2:26am", always Adelaide time. */
export const weekdayTime = (iso: string) => {
  const p = Object.fromEntries(whenFormat.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.hour}:${p.minute}${p.dayPeriod!.toLowerCase()}`;
};
export const days = (n: number) => (n < 0 ? "Expired" : n === 1 ? "1 day" : `${n.toLocaleString("en-AU")} days`);
