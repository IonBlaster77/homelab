// What can be done about an open finding, and by whom. One group each,
// checked in this order:
//
//   none      No fixed version is published.
//   waiting   A fix exists, but the image is on the hold list (holds.json).
//   update    A newer image is out. Not checked: whether it has the fix.
//   rebuild   A fixed package exists, but no newer image: rebuild it ourselves.
//
// The hold list is a reviewed file in git, so it must not be able to hide
// danger: a known-exploited finding keeps its due date even when held, a hold
// stops working after its review date, and an unreadable list means no holds.
import { readFileSync } from "node:fs";
import { slaDays } from "../collector/priority.ts";

export type ActionGroup = "update" | "rebuild" | "waiting" | "none";

export interface Hold {
  /** Exact images, registry/repository without a tag. */
  images: string[];
  reason: string;
  /** What ends the hold. */
  until: string;
  link: string;
  /** Last day (Adelaide) the hold counts, YYYY-MM-DD. */
  reviewBy: string;
}

const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isDate = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
};

/** Strict: one bad entry rejects the list, so a typo can't half-apply. */
export function parseHolds(text: string): Hold[] {
  const doc = JSON.parse(text) as { holds?: unknown };
  if (!Array.isArray(doc?.holds)) throw new Error("holds: no holds array");
  const seen = new Set<string>();
  return doc.holds.map((h: Partial<Hold>, i) => {
    if (!Array.isArray(h.images) || h.images.length === 0 || !h.images.every((x) => isText(x) && !/[*@\s]/.test(x)))
      throw new Error(`holds[${i}]: images must be exact names`);
    if (!isText(h.reason) || !isText(h.until)) throw new Error(`holds[${i}]: reason and until are required`);
    if (!isText(h.link) || !h.link.startsWith("https://")) throw new Error(`holds[${i}]: link must be https`);
    if (!isDate(h.reviewBy)) throw new Error(`holds[${i}]: reviewBy must be YYYY-MM-DD`);
    for (const image of h.images) {
      if (seen.has(image)) throw new Error(`holds[${i}]: ${image} is listed twice`);
      seen.add(image);
    }
    return { images: h.images, reason: h.reason, until: h.until, link: h.link, reviewBy: h.reviewBy };
  });
}

const adelaideDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Adelaide", year: "numeric", month: "2-digit", day: "2-digit" });

/** Holds still in force at `now`, by image. */
export function activeHolds(holds: Hold[], now: Date): Map<string, Hold> {
  const today = adelaideDay.format(now);
  return new Map(holds.filter((h) => h.reviewBy >= today).flatMap((h) => h.images.map((i) => [i, h] as const)));
}

/** Read on every refresh, so an edit applies without a restart. */
export function loadHolds(path: string | undefined, onError: (e: unknown) => void): Hold[] {
  if (!path) return [];
  try {
    return parseHolds(readFileSync(path, "utf8"));
  } catch (e) {
    onError(e);
    return [];
  }
}

export interface ActionInput {
  image: string;
  severity: string;
  kev: boolean;
  fixedVersion: string;
  fixAvailableAt: string | null;
  fixInControlAt: string | null;
}

export interface Action {
  group: ActionGroup;
  hold: Hold | null;
  /** When the fix should be in: first usable fix + SLA. Null without a fix. */
  dueAt: string | null;
  /** Days past due (positive) or left (negative). Null without a due date, or while held. */
  overdueDays: number | null;
}

const DAY = 86_400_000;

export function actionFor(f: ActionInput, holds: Map<string, Hold>, now: Date): Action {
  if (f.fixedVersion === "") return { group: "none", hold: null, dueAt: null, overdueDays: null };
  const hold = holds.get(f.image) ?? null;
  const group: ActionGroup = hold ? "waiting" : f.fixInControlAt ? "update" : "rebuild";
  const start = f.fixInControlAt ?? f.fixAvailableAt;
  const due = start ? new Date(new Date(start).getTime() + slaDays(f.severity, f.kev) * DAY) : null;
  return {
    group,
    hold,
    dueAt: due?.toISOString() ?? null,
    overdueDays: due && (!hold || f.kev) ? Math.floor((now.getTime() - due.getTime()) / DAY) : null,
  };
}
