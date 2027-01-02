// The start page's own settings: which apps to show, in which groups, and the
// favourites. A reviewed file in git (configmap-start-page.yaml).
import { readFileSync } from "node:fs";

export interface AppEntry {
  name: string;
  about: string;
  group: string;
  /** A file in web/public/icons, or lucide:<name>. */
  icon: string;
  url: string;
  /** namespace/Kind/name; absent for things outside the cluster. */
  workload?: string;
  /** The container whose version is shown; default: named like the workload. */
  container?: string;
  argo?: string;
  /** PromQL, 1 = up. */
  check?: string;
  /** Why it is off on purpose. */
  parked?: string;
}

export interface StartPage {
  favourites: string[];
  groups: string[];
  apps: AppEntry[];
  alerts: Record<string, { title: string; text: string }>;
  /** Better names for access points and workloads than their own. */
  names: Record<string, string>;
  /** Plain words for a failing rule on the Compliance page. {n} = how many. */
  rules: Record<string, { title: string; text: string; /** Nothing to do until someone else ships a fix. */ waiting?: boolean }>;
}

export const EMPTY: StartPage = { favourites: [], groups: [], apps: [], alerts: {}, names: {}, rules: {} };

const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const KEYS = new Set(["name", "about", "group", "icon", "url", "workload", "container", "argo", "check", "parked"]);

/** Strict: one bad entry rejects the file, so a typo can't half-apply. */
export function parseStartPage(text: string): StartPage {
  const d = JSON.parse(text) as Partial<StartPage>;
  if (!Array.isArray(d?.apps) || !Array.isArray(d.groups) || !Array.isArray(d.favourites)) throw new Error("apps, groups and favourites must be lists");
  const names = new Set<string>();
  for (const a of d.apps) {
    const where = `app ${JSON.stringify(a?.name ?? "?")}`;
    for (const k of ["name", "about", "group", "icon", "url"] as const) if (!isText(a?.[k])) throw new Error(`${where}: ${k} is required`);
    for (const [k, v] of Object.entries(a)) {
      if (!KEYS.has(k)) throw new Error(`${where}: unknown setting ${k}`);
      if (!isText(v)) throw new Error(`${where}: ${k} must be text`);
    }
    if (names.has(a.name)) throw new Error(`${where} is listed twice`);
    names.add(a.name);
    if (!d.groups.includes(a.group)) throw new Error(`${where}: unknown group ${a.group}`);
    if (!/^https?:\/\//.test(a.url)) throw new Error(`${where}: url must start with http`);
    if (!/^(lucide:[a-z0-9-]+|[a-z0-9-]+\.(png|svg))$/.test(a.icon)) throw new Error(`${where}: bad icon name`);
    if (!a.workload === !a.check) throw new Error(`${where}: needs a workload or a check, not both`);
    if (a.workload && !/^[a-z0-9-]+\/(Deployment|StatefulSet|DaemonSet)\/[a-z0-9.-]+$/.test(a.workload)) throw new Error(`${where}: workload must be namespace/Kind/name`);
  }
  for (const f of d.favourites) if (!names.has(f)) throw new Error(`favourite ${JSON.stringify(f)} is not in the app list`);
  const alerts = d.alerts ?? {};
  for (const [k, v] of Object.entries(alerts)) if (!isText(v?.title) || !isText(v?.text)) throw new Error(`alert ${k}: title and text are required`);
  const nicknames = d.names ?? {};
  for (const [k, v] of Object.entries(nicknames)) if (!isText(v)) throw new Error(`name ${k}: must be text`);
  const rules = d.rules ?? {};
  for (const [k, v] of Object.entries(rules)) if (!isText(v?.title) || !isText(v?.text) || !["undefined", "boolean"].includes(typeof v.waiting)) throw new Error(`rule ${k}: title and text are required, waiting is true or false`);
  return { favourites: d.favourites, groups: d.groups, apps: d.apps, alerts, names: nicknames, rules };
}

/** Read on every refresh, so an edit applies without a restart. */
export function loadStartPage(path: string | undefined): { page: StartPage; error: string | null } {
  if (!path) return { page: EMPTY, error: "START_PAGE_FILE is not set" };
  try {
    return { page: parseStartPage(readFileSync(path, "utf8")), error: null };
  } catch (e) {
    return { page: EMPTY, error: e instanceof Error ? e.message : String(e) };
  }
}
