// The Security page's rules, without any UI: one row per flaw, and the two
// image lists. Pure, so test/page.test.ts can check them.
import type { ActionGroup, Exposure, FindingRow, Priority, Severity } from "./api.ts";

export const SEVERITIES: Severity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"];
export const PRIORITIES: Priority[] = ["P1", "P2", "P3", "P4"];
/** Most useful first: what we can act on, then what we wait for. */
export const GROUPS: ActionGroup[] = ["update", "rebuild", "waiting", "none"];
export const CAN_FIX = "update,rebuild";

const rank = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k, i) => [k, i])) as Record<K, number>;
const SEV_RANK = rank(SEVERITIES);
const P_RANK = rank(PRIORITIES);
const GROUP_RANK = rank(GROUPS);
const EXP_RANK = rank<Exposure>(["internet", "lan", "internal"]);

type Ranked = Pick<FindingRow, "id" | "image" | "priority" | "severity" | "score" | "epss" | "exposure" | "overdueDays" | "ageDays">;
type Compare = (a: Ranked, b: Ranked) => number;

/** Default order: priority, then exploit likelihood, then severity, then exposure. */
export const byRisk: Compare = (a, b) =>
  P_RANK[a.priority] - P_RANK[b.priority] ||
  (b.epss ?? 0) - (a.epss ?? 0) ||
  SEV_RANK[a.severity] - SEV_RANK[b.severity] ||
  EXP_RANK[a.exposure] - EXP_RANK[b.exposure] ||
  a.id - b.id;

export type SortKey = "priority" | "severity" | "epss" | "exposure" | "due" | "age" | "image";
export const COMPARE: Record<SortKey, Compare> = {
  priority: byRisk,
  severity: (a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || (b.score ?? 0) - (a.score ?? 0) || byRisk(a, b),
  epss: (a, b) => (b.epss ?? -1) - (a.epss ?? -1) || byRisk(a, b),
  exposure: (a, b) => EXP_RANK[a.exposure] - EXP_RANK[b.exposure] || byRisk(a, b),
  due: (a, b) => (b.overdueDays ?? -1e9) - (a.overdueDays ?? -1e9) || byRisk(a, b),
  age: (a, b) => b.ageDays - a.ageDays || byRisk(a, b),
  image: (a, b) => a.image.localeCompare(b.image) || byRisk(a, b),
};

/** One flaw in one image. The same CVE in openssl and libssl3 is one line. */
export interface FlawImage {
  image: string;
  /** What the details panel opens: the package we can do most about. */
  main: FindingRow;
  packages: string[];
}

/** One flaw across all its images. Each value is the worst of its findings. */
export interface Flaw extends Ranked {
  vulnId: string;
  kev: boolean;
  /** The best we can do for any of its images, and for how many. */
  group: ActionGroup;
  groupImages: number;
  packages: string[];
  fixedVersions: string[];
  workloads: string[];
  images: FlawImage[];
}

const uniq = (xs: string[]) => [...new Set(xs)];
const max = (xs: (number | null)[]) => xs.reduce((m, x) => (x === null ? m : m === null ? x : Math.max(m, x)), null);
const best = <K extends string>(xs: K[], r: Record<K, number>) => xs.reduce((m, x) => (r[x] < r[m] ? x : m));
const byAction = (a: FindingRow, b: FindingRow) => GROUP_RANK[a.group] - GROUP_RANK[b.group] || byRisk(a, b);

function collect<T>(rows: T[], key: (r: T) => string): T[][] {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const g = m.get(key(r));
    if (g) g.push(r);
    else m.set(key(r), [r]);
  }
  return [...m.values()];
}

/** Every finding lands in exactly one flaw. Unsorted. */
export function groupFlaws(rows: FindingRow[]): Flaw[] {
  return collect(rows, (f) => f.vulnId).map((fs) => {
    const group = best(fs.map((f) => f.group), GROUP_RANK);
    const images = collect(fs, (f) => f.image).map((g) => {
      const s = [...g].sort(byAction);
      return { image: s[0]!.image, main: s[0]!, packages: uniq(s.map((f) => f.pkgName)) };
    });
    images.sort((a, b) => byAction(a.main, b.main));
    const ordered = [...fs].sort(byAction);
    return {
      id: fs.reduce((m, f) => Math.min(m, f.id), fs[0]!.id),
      vulnId: fs[0]!.vulnId,
      kev: fs.some((f) => f.kev),
      priority: best(fs.map((f) => f.priority), P_RANK),
      severity: best(fs.map((f) => f.severity), SEV_RANK),
      exposure: best(fs.map((f) => f.exposure), EXP_RANK),
      score: max(fs.map((f) => f.score)),
      epss: max(fs.map((f) => f.epss)),
      overdueDays: max(fs.map((f) => f.overdueDays)),
      ageDays: max(fs.map((f) => f.ageDays)) ?? 0,
      image: images[0]!.image,
      group,
      groupImages: images.filter((i) => i.main.group === group).length,
      packages: uniq(ordered.map((f) => f.pkgName)),
      fixedVersions: uniq(ordered.map((f) => f.fixedVersion).filter(Boolean)),
      workloads: uniq(fs.flatMap((f) => f.workloads)).sort(),
      images,
    };
  });
}

export interface ImageRow {
  image: string;
  /** Findings by priority: what we can fix (patch list) or all (risk list). */
  by: Record<Priority, number>;
  severe: number;
  internet: boolean;
  /** Findings we can act on now. */
  canFix: number;
  overdue: number;
  /** Days to the nearest due date, negative when past it; null without one. */
  daysLeft: number | null;
  group: ActionGroup;
}

const severe = (f: FindingRow) => f.severity === "CRITICAL" || f.severity === "HIGH";
export const canFix = (f: FindingRow) => f.group === "update" || f.group === "rebuild";

function imageRows(rows: FindingRow[]): ImageRow[] {
  return collect(rows, (f) => f.image).map((fs) => {
    const by: Record<Priority, number> = { P1: 0, P2: 0, P3: 0, P4: 0 };
    for (const f of fs) by[f.priority]++;
    const worstDue = max(fs.map((f) => f.overdueDays));
    return {
      image: fs[0]!.image,
      by,
      severe: fs.filter(severe).length,
      internet: fs.some((f) => f.exposure === "internet"),
      canFix: fs.filter(canFix).length,
      overdue: fs.filter((f) => (f.overdueDays ?? 0) > 0).length,
      daysLeft: worstDue === null ? null : 0 - worstDue,
      group: best(fs.map((f) => f.group), GROUP_RANK),
    };
  });
}

const byPriority = (a: ImageRow, b: ImageRow) => b.by.P1 - a.by.P1 || b.by.P2 - a.by.P2 || b.by.P3 - a.by.P3;

/** Images with something we can fix today, counting only those findings. */
export function patchFirst(rows: FindingRow[]): ImageRow[] {
  return imageRows(rows.filter(canFix)).sort(
    (a, b) => b.overdue - a.overdue || byPriority(a, b) || b.severe - a.severe || b.canFix - a.canFix || a.image.localeCompare(b.image),
  );
}

/** Images by their P1, then P2, then P3 findings, whether or not a fix exists. */
export function highestRisk(rows: FindingRow[]): ImageRow[] {
  return imageRows(rows.filter((f) => f.priority !== "P4")).sort((a, b) => byPriority(a, b) || a.image.localeCompare(b.image));
}

/** We already build this image ourselves, so a recipe for it exists. */
export const hasRecipe = (image: string) => image.startsWith("ghcr.io/ionblaster77/patched/");
