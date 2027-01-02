// The Updates page: which updates can go in, which need work or wait for
// someone else, what we run, and what has to be renewed. Updates come from the
// collector's saved copy of GitHub (collector/github.ts), versions and expiry
// dates live from Prometheus.
//
// Rule: an update is only "ready" when everything about it is known. Missing
// checks or review facts put it under "checking", never "ready".
import type { Pool } from "pg";
import { EMPTY, SNAPSHOT, type UpdatePr, type UpdatesSnapshot } from "../collector/github.ts";
import type { Sample } from "../collector/prom.ts";
import type { AppEntry } from "./start-page.ts";

export const UPDATE_QUERIES = {
  nodes: "group by (node, os_image, kernel_version, container_runtime_version, kubelet_version) (kube_node_info)",
  routeros: "routeros_patch_info",
  routerosPending: "routeros_update_available",
  wifi: "group by (name, version) (unpoller_device_info)",
  wifiPending: "max by (name) (unpoller_device_upgradable)",
  unifiPending: "max by (__name__) ({__name__=~\"unpoller_controller_update_available|unpoller_console_update_available\"})",
  unifi: "group by (version, console_version) (unpoller_controller_info)",
  expiry: "expiry:days_left",
  renewsIn: "expiry:renews_in_days",
} as const;
type QueryName = keyof typeof UPDATE_QUERIES;
export type UpdateResults = { [K in QueryName]?: Sample[] };

export type Group = "ready" | "work" | "waiting" | "checking";
export type Tone = "ok" | "warn" | "bad" | "off";

export interface Fact {
  tone: Tone;
  kind: "check" | "restart" | "rebuild" | "flaws" | "wait" | "hand" | "undo" | "related";
  text: string;
}

export interface Update {
  number: number;
  name: string;
  about: string | null;
  /** A file in /icons, or null. */
  icon: string | null;
  from: string | null;
  to: string | null;
  group: Group;
  why: string;
  facts: Fact[];
  openDays: number;
  url: string;
}

export interface VersionLine {
  key: string;
  name: string;
  icon: string | null;
  version: string | null;
  text: string;
  tone: Tone;
}

const DAY = 86_400_000;
const PR_URL = "https://github.com/IonBlaster77/homelab/pull/";
const num = (s: Sample) => Number(s.value[1]);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const bare = (v: string | undefined) => v?.replace(/^v(?=\d)/, "") ?? "";
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Updates that aren't one of the start page's apps. */
const KNOWN: Record<string, { name: string; about: string; icon?: string }> = {
  kubernetes: { name: "Kubernetes", about: "The cluster itself", icon: "kubernetes.png" },
  kubectl: { name: "kubectl", about: "Helper used by cluster jobs", icon: "kubernetes.png" },
  "gateway-api": { name: "Gateway API", about: "Web routing rules" },
  talos: { name: "Talos", about: "The nodes' operating system" },
  homepage: { name: "Homepage", about: "The dashboard before Atlas" },
  langfuse: { name: "Langfuse", about: "AI usage tracking" },
  renovate: { name: "Renovate", about: "Finds our updates" },
  "cnpg postgresql": { name: "Postgres", about: "Database images" },
};

/** Plain words for a failed check. */
const CHECK_TEXT: Record<string, string> = {
  "client-skew": "Its version is too far from our cluster's.",
  kyverno: "It breaks one of our security rules.",
  manifests: "The cluster files have a problem with it.",
  "sops-mac": "It damages an encrypted file.",
  scan: "A secret or flaw scan failed.",
  image: "The image does not build with it.",
  check: "Its tests fail.",
};
/** These fail on purpose on updates that are done by hand. */
const ON_PURPOSE = new Set(["tracking-only", "sops-mac", "upstream-deps"]);

const HOLD_TEXT: Record<string, string> = {
  "cilium-k8s": "Waiting for a Cilium release that supports it.",
  "cilium-gateway-api": "Waiting for a Cilium release built for it.",
  "talos-k8s": "Waiting for a Talos release that supports it.",
  "talos-upgrade-path": "Another Talos version has to come first.",
};

function naming(pr: UpdatePr, apps: AppEntry[]): Pick<Update, "name" | "about" | "icon"> {
  const k = pr.name.toLowerCase();
  const own = KNOWN[k];
  if (own) return { name: own.name, about: own.about, icon: own.icon ?? null };
  const app = apps.find((a) => a.workload?.split("/")[2] === k || a.name.toLowerCase().replaceAll(" ", "-") === k);
  if (app) return { name: app.name, about: app.about, icon: app.icon.startsWith("lucide:") ? null : app.icon };
  const builds = pr.details?.review?.builds ?? [];
  return { name: pr.name, about: builds.length ? `Used inside ${list(builds.map(title))}` : null, icon: null };
}

function judge(pr: UpdatePr): { group: Group; why: string; facts: Fact[] } {
  const d = pr.details;
  const r = d?.review ?? null;
  const has = (l: string) => pr.labels.includes(l);
  const byHand = has("tracking-only");
  const failed = (d?.checks.failed ?? []).filter((c) => !(byHand && ON_PURPOSE.has(c)) && !(has("upstream-hold") && c === "upstream-deps"));
  const facts: Fact[] = [];
  const fact = (tone: Tone, kind: Fact["kind"], text: string) => facts.push({ tone, kind, text });

  // What stands in the way, most important first.
  const work: string[] = [];
  for (const c of failed) {
    const text = CHECK_TEXT[c] ?? `The check "${c}" fails.`;
    work.push(text);
    fact("bad", "check", CHECK_TEXT[c] ? `${text.slice(0, -1)} (check "${c}")` : text);
  }
  if (d && d.checks.running.length) fact("off", "check", `${plural(d.checks.running.length, "check")} still running`);
  else if (d && !failed.length && d.checks.passed > 0) fact("ok", "check", byHand ? "Every check that matters passes" : "All checks pass");
  if (d?.conflict) {
    work.push("It conflicts with a newer change.");
    fact("bad", "check", "Conflicts with a newer change in our files");
  }

  if (has("stale-patch") || r?.stale.length) {
    work.push(`We run our own patched copy, so rebuild that first.`);
    fact("warn", "rebuild", r?.stale.length ? `Rebuild our patched ${r.stale.length === 1 ? "image" : `images (${r.stale.length})`} from ${list([...new Set(r.stale.map((s) => bare(s.upstream)))])} first. Merging before that changes nothing.` : "Rebuild our patched image first. Merging before that changes nothing.");
  }
  if (r?.builds.length) {
    const own = list(r.builds.map(title));
    work.push(`${own} needs a new image and a short restart to use it.`);
    fact("warn", "rebuild", `Merging alone changes nothing running. ${own} needs a new image, then restarts briefly.`);
  }
  if (r?.immutable || has("immutable-change")) {
    work.push("Something has to be recreated by hand.");
    fact("bad", "hand", "It changes a setting Kubernetes can't change in place, so something has to be deleted and recreated");
  }
  if (r?.lost || has("values-drift")) {
    work.push("The new version no longer knows one of our settings.");
    fact("bad", "check", "The new version no longer knows one of our settings");
  }
  if (r?.migrations || has("migrations")) {
    work.push("It changes its database, so back up first.");
    fact("warn", "undo", "It changes its database. Going back needs a backup from before.");
  }
  if (r?.vulns?.introduced || has("new-vulns")) work.push(r?.vulns?.introduced ? `It adds ${plural(r.vulns.introduced, "Critical or High flaw")}.` : "It adds Critical or High flaws.");
  if (byHand) {
    work.push("Done by hand, not by merging.");
    fact("warn", "hand", "Done by hand. Never merge this pull request.");
  } else if (has("needs-planning")) {
    work.push("It needs a plan first.");
    fact("warn", "hand", "It needs a plan first");
  }

  if (r) {
    if (r.restarts) fact(r.downtime ? "warn" : "ok", "restart", `${plural(r.restarts, "workload")} ${r.restarts === 1 ? "restarts" : "restart"}${r.downtime ? `, ${r.downtime === r.restarts ? "with" : `${r.downtime} with`} a short outage` : " without an outage"}`);
    else if (!r.stale.length && !r.builds.length && !byHand) fact("ok", "restart", "Nothing restarts");
    if (r.vulns) fact(r.vulns.introduced ? "warn" : "ok", "flaws", r.vulns.introduced && !r.vulns.fixed ? `Adds ${plural(r.vulns.introduced, "Critical or High flaw")}, fixes none` : `Fixes ${r.vulns.fixed ? plural(r.vulns.fixed, "Critical or High flaw") : "no Critical or High flaws"}${r.vulns.fixedKev ? `, ${r.vulns.fixedKev} of them already used by attackers` : ""}, adds ${r.vulns.introduced || "none"}`);
    if (!r.migrations && !byHand) fact("ok", "undo", r.data ? "Undo by reverting. Data written by the new version stays." : "Easy to undo: revert the merge");
    if (r.related.length) fact("off", "related", `${plural(r.related.length, "other open pull request")} ${r.related.length === 1 ? "touches" : "touch"} the same apps`);
  }

  if (has("upstream-hold")) {
    const holds = d?.holds ?? [];
    const held = holds.filter((h) => h.hold);
    const order = held.find((h) => h.rule === "k8s-upgrade-order");
    const first = order && /(\d+\.\d+) first/.exec(order.text)?.[1];
    const other = held.filter((h) => h !== order).map((h) => HOLD_TEXT[h.rule] ?? h.text);
    const why = order ? `Comes after ${first ?? "the version before it"}.${other.length ? ` ${other.join(" ")}` : ""}` : other.join(" ");
    return { group: "waiting", why: why || "Waiting for another project's release.", facts: [...holds.map((h): Fact => ({ tone: h.hold ? "off" : "ok", kind: h.hold ? "wait" : "check", text: h.text })), ...facts] };
  }
  if (work.length) return { group: "work", why: work[0]!, facts };
  if (!d || !r || d.checks.running.length || d.checks.passed === 0) {
    const why = !d ? "Atlas has not looked at it yet." : d.checks.running.length || d.checks.passed === 0 ? "Its checks are still running." : "The checks left no review for Atlas to read.";
    if (d && !r) fact("off", "check", "No review facts yet. They appear the next time its checks run.");
    return { group: "checking", why, facts };
  }
  return { group: "ready", why: `All checks pass. ${r.restarts ? `${plural(r.restarts, "workload")} ${r.restarts === 1 ? "restarts" : "restart"} when you merge${r.downtime ? ", with a short outage" : ""}.` : "Nothing restarts when you merge."}`, facts };
}

const ORDER: Group[] = ["ready", "work", "checking", "waiting"];

export function toUpdate(pr: UpdatePr, apps: AppEntry[], now: Date): Update {
  return {
    number: pr.number,
    ...naming(pr, apps),
    from: pr.from.length ? list([...pr.from].sort((a, b) => Number(newer(a, b)) - Number(newer(b, a)))) : null,
    to: pr.to,
    ...judge(pr),
    openDays: Math.max(0, Math.floor((now.getTime() - Date.parse(pr.createdAt)) / DAY)),
    url: PR_URL + pr.number,
  };
}

/** Numeric, so 1.36.10 is newer than 1.36.9. */
export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
const newest = (xs: string[]) => xs.reduce<string | null>((m, v) => (m === null || newer(v, m) ? v : m), null);
const minor = (v: string) => v.split(".").slice(0, 2).join(".");

function versions(prom: UpdateResults, releases: UpdatesSnapshot["releases"]) {
  const nodes = (prom.nodes ?? [])
    .map(({ metric: m }) => ({
      name: m.node ?? "?",
      talos: /\(v?([^)]+)\)/.exec(m.os_image ?? "")?.[1] ?? m.os_image ?? "?",
      kernel: (m.kernel_version ?? "?").replace(/-talos$/, ""),
      kubernetes: bare(m.kubelet_version) || "?",
      containerd: (m.container_runtime_version ?? "?").replace(/^containerd:\/\//, ""),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const all = (k: "talos" | "kernel" | "kubernetes" | "containerd") => [...new Set(nodes.map((n) => n[k]))].sort();
  const lines: VersionLine[] = [];
  const none = "No numbers from Prometheus";
  const line = (key: string, name: string, icon: string | null, version: string | null, text: string, tone: Tone) => lines.push({ key, name, icon, version, text, tone });

  const k8s = all("kubernetes");
  if (!k8s.length) line("kubernetes", "Kubernetes", "kubernetes.png", null, none, "off");
  else {
    const top = newest(releases.kubernetes);
    const same = newest(releases.kubernetes.filter((v) => minor(v) === minor(k8s[0]!)));
    const behind = same !== null && newer(same, k8s[0]!);
    const text =
      k8s.length > 1 ? "The nodes run different versions" : !top ? "Newest release not known yet" : behind ? `${same} is out` : !newer(top, k8s[0]!) ? `Up to date on all ${nodes.length} nodes` : `${same ? `Newest ${minor(k8s[0]!)}. ` : ""}${top} is the newest release.`;
    line("kubernetes", "Kubernetes", "kubernetes.png", list(k8s), text, k8s.length > 1 || behind ? "warn" : top ? "ok" : "off");
  }
  const talos = all("talos");
  if (!talos.length) line("talos", "Talos", null, null, none, "off");
  else {
    const behind = releases.talos !== null && talos.some((v) => newer(releases.talos!, v));
    line("talos", "Talos", null, list(talos), talos.length > 1 ? "The nodes run different versions" : releases.talos === null ? "Newest release not known yet" : behind ? `${releases.talos} is out` : `Up to date on all ${nodes.length} nodes`, talos.length > 1 || behind ? "warn" : releases.talos === null ? "off" : "ok");
  }
  for (const [device, name] of [["router", "Router"], ["switch", "Core switch"]] as const) {
    const m = prom.routeros?.find((s) => s.metric.device === device)?.metric;
    const pending = prom.routerosPending?.find((s) => s.metric.device === device);
    if (!m) line(device, name, "mikrotik.png", null, none, "off");
    else {
      const old = m.version?.startsWith("6.") ? " Version 7 is a planned move." : "";
      line(device, name, "mikrotik.png", m.version ?? null, !pending ? "Could not check for a newer version" : num(pending) ? `${m.latest} is out.` : old ? `Up to date.${old}` : "Up to date", !pending ? "off" : num(pending) ? "warn" : "ok");
    }
  }
  const aps = (prom.wifi ?? []).map((s) => s.metric);
  if (!aps.length) line("wifi", "Wi-Fi access points", "unifi.png", null, none, "off");
  else {
    const flags = aps.map((a) => prom.wifiPending?.find((s) => s.metric.name === a.name));
    const waiting = flags.filter((f) => f && num(f)).length;
    const known = flags.every((f) => f !== undefined);
    line("wifi", "Wi-Fi access points", "unifi.png", list([...new Set(aps.map((a) => (a.version ?? "?").split(".").slice(0, 3).join(".")))]), waiting ? `${waiting} of ${aps.length} have an update waiting` : known ? (aps.length === 2 ? "Both up to date" : "Up to date") : "Could not check for a newer version", waiting ? "warn" : known ? "ok" : "off");
  }
  const flag = (n: string) => prom.unifiPending?.find((s) => s.metric.__name__ === n);
  for (const [key, name, metric] of [["unifi", "UniFi controller", "unpoller_controller_update_available"], ["unifi-os", "UniFi OS", "unpoller_console_update_available"]] as const) {
    const f = flag(metric);
    const version = prom.unifi?.[0]?.metric[key === "unifi" ? "version" : "console_version"] || null;
    line(key, name, "unifi.png", version, !f ? (version ? "Could not check for a newer version" : none) : num(f) ? "An update is waiting" : "Up to date", !f ? "off" : num(f) ? "warn" : "ok");
  }
  return { lines, nodes };
}

const RENEWAL_NAMES: Record<string, string> = {
  "github-pat-wsl-admin": "GitHub token",
  "admin-talosconfig": "Admin certificates",
  "admin-kubeconfig": "Admin certificates",
  "internal-signing-ca-renew-by": "Internal signing certificate",
  "internal-root-ca-renew-by": "Internal root certificate",
  "talos-ca": "Talos root certificate",
  "kubernetes-ca": "Kubernetes root certificate",
};
export const renewalName = (item: string) => RENEWAL_NAMES[item] ?? item;

export interface Renewal {
  name: string;
  days: number;
  on: string;
}

function renewals(prom: UpdateResults, now: Date) {
  if (!prom.expiry?.length) return null;
  const entry = (name: string, days: number): Renewal => ({ name, days: Math.floor(days), on: new Date(now.getTime() + days * DAY).toISOString() });
  const rows = prom.expiry.map((s) => ({ item: s.metric.item ?? "?", kind: s.metric.kind, auto: s.metric.renews === "auto", days: num(s) }));
  const manual = new Map<string, Renewal>();
  for (const r of rows.filter((r) => !r.auto).sort((a, b) => a.days - b.days)) {
    const name = renewalName(r.item);
    if (!manual.has(name)) manual.set(name, entry(name, r.days));
  }
  const auto = rows.filter((r) => r.auto);
  const next = (prom.renewsIn ?? []).map((s) => ({ item: s.metric.item ?? "?", days: num(s) })).sort((a, b) => a.days - b.days)[0];
  return {
    manual: [...manual.values()],
    auto: auto.length,
    // Under two weeks left means the renewal that should have happened didn't.
    stuck: auto.filter((r) => r.days < 14).map((r) => entry(r.item, r.days)),
    next: next ? entry(next.item, next.days) : null,
    domains: auto.filter((r) => r.kind === "domain").map((r) => entry(r.item, r.days)),
  };
}

export interface UpdatesInputs {
  /** Undefined: the database couldn't be read. Null: nothing saved yet. */
  saved: { data: UpdatesSnapshot; fetchedAt: string } | null | undefined;
  prom: UpdateResults;
  apps: AppEntry[];
}

export function buildUpdates(inp: UpdatesInputs, now = new Date()) {
  const data = inp.saved?.data ?? EMPTY;
  const week = now.getTime() - 7 * DAY;
  const updates = data.open.map((p) => toUpdate(p, inp.apps, now)).sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || a.number - b.number);
  const named = (x: { name: string }) => KNOWN[x.name.toLowerCase()]?.name ?? inp.apps.find((a) => a.workload?.split("/")[2] === x.name.toLowerCase())?.name ?? x.name;
  return {
    at: now.toISOString(),
    /** When GitHub was last read; null if never. */
    github: inp.saved?.fetchedAt ?? null,
    databaseDown: inp.saved === undefined,
    missing: (Object.keys(UPDATE_QUERIES) as QueryName[]).filter((q) => !inp.prom[q]),
    updates,
    counts: Object.fromEntries(ORDER.map((g) => [g, updates.filter((u) => u.group === g).length])) as Record<Group, number>,
    merged: data.merged.filter((m) => Date.parse(m.at) >= week).map((m) => ({ ...m, name: named(m), url: PR_URL + m.number })),
    skipped: data.skipped.map((s) => ({ ...s, name: named(s), url: s.number === null ? null : PR_URL + s.number })),
    ...versions(inp.prom, data.releases),
    renewals: renewals(inp.prom, now),
  };
}
export type Updates = ReturnType<typeof buildUpdates>;

/** Null until the collector has written it, also on a database from before the table existed. */
export async function savedUpdates(pool: Pick<Pool, "query">): Promise<{ data: UpdatesSnapshot; fetchedAt: string } | null> {
  try {
    const { rows } = await pool.query(`select data, fetched_at from source_snapshots where name = '${SNAPSHOT}'`);
    return rows[0] ? { data: { ...EMPTY, ...rows[0].data }, fetchedAt: new Date(rows[0].fetched_at).toISOString() } : null;
  } catch (e) {
    if ((e as { code?: string }).code === "42P01") return null; // the web can start before the collector's migration
    throw e;
  }
}
