// The start page: what needs a look, every app's status, and the lab's health
// in a few lines. Live numbers come from Prometheus (fixed queries below, and
// the checks in the settings file), flaws from Atlas' own database.
//
// Rule for all of it: missing data is never shown as healthy. An app or a
// count Prometheus has nothing about is "unknown", and a failed query is
// itself something that needs a look.
import type { Sample } from "../collector/prom.ts";
import type { OpenFinding } from "./security.ts";
import type { AppEntry, StartPage } from "./start-page.ts";
import { renewalName, type Group } from "./updates.ts";

const KSM = "kube_deployment_spec_replicas kube_deployment_status_replicas_ready kube_statefulset_replicas kube_statefulset_status_replicas_ready kube_daemonset_status_desired_number_scheduled kube_daemonset_status_number_ready".split(" ");

export const QUERIES = {
  workloads: `max by (__name__, namespace, deployment, statefulset, daemonset) ({__name__=~"${KSM.join("|")}"})`,
  images: "group by (namespace, pod, container, image_spec) (kube_pod_container_info)",
  nodes: 'max by (node) (kube_node_status_condition{condition="Ready",status="true"})',
  nodeInfo: "group by (node, internal_ip, kubelet_version) (kube_node_info)",
  controlPlanes: 'group by (node) (kube_node_role{role="control-plane"})',
  cpu: '100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[10m])))',
  memory: "100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)",
  temperature: "max by (instance) (node_hwmon_temp_celsius)",
  disk: "max by (node) (100 * longhorn_disk_usage_bytes / longhorn_disk_capacity_bytes)",
  // Detached volumes report "unknown" robustness: not in use, not a fault.
  volumes: "count by (state) (longhorn_volume_robustness == 1)",
  // Every database seen in the last day, so one that vanishes still counts.
  databasesSeen: "count by (namespace, cluster) (last_over_time(cnpg_collector_up[1d]))",
  databasesUp: "min by (namespace, cluster) (cnpg_collector_up)",
  backups: 'max by (namespace, cluster) (label_replace(barman_cloud_cloudnative_pg_io_last_available_backup_timestamp, "cluster", "$1", "pod", "(.*)-[0-9]+"))',
  probes: "min by (target, instance) (probe_success)",
  renewals: 'expiry:days_left{renews="manual"}',
  alerts: 'ALERTS{alertstate="firing",severity=~"warning|critical"}',
} as const;
type QueryName = keyof typeof QUERIES;

export interface PromAlert {
  labels: Record<string, string>;
  annotations: Record<string, string>;
  state: string;
}

export type Results = { [K in QueryName]?: Sample[] };

export interface Inputs {
  page: StartPage;
  pageError: string | null;
  /** A query that failed is absent. */
  prom: Results;
  /** Annotations for firing alerts; absent if they couldn't be read. */
  alertTexts?: PromAlert[];
  /** Results of the settings file's own checks, by app name. */
  checks: Map<string, Sample[]>;
  /** Absent if the database couldn't be read. */
  findings?: OpenFinding[];
  /** namespace/Kind/name -> internet | lan. */
  exposure: Map<string, string>;
  trivyDatabase: string | null;
  collector: string | null;
  /** Counts for the Updates line; null when they could not be read. */
  updates?: { counts: Record<Group, number>; github: string } | null;
}

export type Status = "ok" | "down" | "parked" | "unknown";

export interface HomeApp {
  name: string;
  about: string;
  group: string;
  icon: string;
  url: string;
  favourite: boolean;
  status: Status;
  statusText: string;
  version: string | null;
  /** Opens only at home or on the VPN. */
  homeOnly: boolean;
  workload: string | null;
  argo: string | null;
  findings: { open: number; p1p2: number; fix: number } | null;
}

export interface Attention {
  level: "bad" | "warn";
  title: string;
  text: string;
  /** A page in Atlas, or an https link. */
  link: string | null;
}

export interface HealthLine {
  key: "nodes" | "volumes" | "databases" | "backups" | "network";
  level: "ok" | "warn" | "bad" | "unknown";
  title: string;
  text: string;
}

const HOUR = 3_600_000;
const num = (s: Sample) => Number(s.value[1]);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const few = (xs: string[]) => (xs.length > 4 ? `${xs.slice(0, 3).join(", ")} and ${xs.length - 3} more` : list(xs));

/** "ghcr.io/x/radarr:7.1.2-ls333-patched.20270101@sha256:…" -> "7.1.2". Null without a tag. */
export function versionOf(image: string | undefined): string | null {
  const last = image?.split("@")[0]!.split("/").at(-1) ?? "";
  const tag = last.includes(":") ? last.slice(last.indexOf(":") + 1) : "";
  return tag.replace(/^v(?=\d)/, "").replace(/[-_].*$/, "") || null;
}

interface Workload {
  id: string;
  want: number;
  ready: number;
}

export function workloadsFrom(rows: Sample[]): Map<string, Workload> {
  const out = new Map<string, Workload>();
  for (const r of rows) {
    const m = r.metric;
    const [kind, name] = m.deployment ? ["Deployment", m.deployment] : m.statefulset ? ["StatefulSet", m.statefulset] : ["DaemonSet", m.daemonset];
    const id = `${m.namespace}/${kind}/${name}`;
    const w = out.get(id) ?? { id, want: NaN, ready: NaN };
    if (/ready$/.test(m.__name__ ?? "")) w.ready = num(r);
    else w.want = num(r);
    out.set(id, w);
  }
  return out;
}

function appFrom(a: AppEntry, inp: Inputs, workloads: Map<string, Workload>, byWorkload: Map<string, OpenFinding[]>): HomeApp {
  let status: Status = "unknown";
  let statusText = "No status from Prometheus";
  let version: string | null = null;
  let findings: HomeApp["findings"] = null;
  if (a.workload) {
    const [ns, , name] = a.workload.split("/") as [string, string, string];
    const w = workloads.get(a.workload);
    if (w && !Number.isNaN(w.want) && !Number.isNaN(w.ready)) {
      status = w.want === 0 ? (a.parked ? "parked" : "down") : w.ready > 0 ? "ok" : "down";
      statusText = w.want === 0 ? (a.parked ?? "Turned off") : `${w.ready} of ${plural(w.want, "copy", "copies")} running`;
    }
    const container = a.container ?? name;
    version = versionOf(inp.prom.images?.find((s) => s.metric.namespace === ns && s.metric.container === container && s.metric.pod?.startsWith(`${name}-`))?.metric.image_spec);
    if (inp.findings) {
      const fs = byWorkload.get(a.workload) ?? [];
      findings = { open: fs.length, p1p2: fs.filter((f) => f.priority === "P1" || f.priority === "P2").length, fix: fs.filter((f) => f.group !== "none").length };
    }
  } else {
    const r = inp.checks.get(a.name);
    if (r?.length) {
      status = r.every((s) => num(s) === 1) ? "ok" : "down";
      statusText = status === "ok" ? "Answering" : "Not answering";
    }
  }
  return {
    name: a.name,
    about: a.about,
    group: a.group,
    icon: a.icon,
    url: a.url,
    favourite: inp.page.favourites.includes(a.name),
    status,
    statusText,
    version,
    homeOnly: !a.workload || inp.exposure.get(a.workload) !== "internet",
    workload: a.workload ?? null,
    argo: a.argo ?? null,
    findings,
  };
}

const PROBE_NAMES: Record<string, string> = { "nas-nfs": "the NAS", "kea-ctrl-agent": "DHCP", "network-switches": "a switch", "adguard-dns": "DNS", "cilium-gateway": "the gateway" };

function alertItems(inp: Inputs, nodeByIp: Map<string, string>): Attention[] {
  const groups = new Map<string, Sample[]>();
  for (const s of inp.prom.alerts ?? []) {
    const k = s.metric.alertname ?? "?";
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  return [...groups].map(([name, rows]) => {
    const own = inp.page.alerts[name];
    const texts = inp.alertTexts?.filter((a) => a.state === "firing" && a.labels.alertname === name) ?? [];
    const nodes = [...new Set(rows.map((r) => nodeByIp.get((r.metric.instance ?? "").split(":")[0]!) ?? r.metric.node).filter((n) => n !== undefined))].sort();
    const ann = texts[0]?.annotations;
    const runbook = ann?.runbook_url;
    const level = rows.some((r) => r.metric.severity === "critical") ? "bad" : "warn";
    if (own) return { level, title: own.title.replace("{nodes}", nodes.length ? few(nodes) : "the cluster"), text: own.text, link: runbook?.startsWith("https://") ? runbook : null };
    const text = ann?.description ?? ann?.message ?? "";
    return {
      level,
      title: ann?.summary || name,
      text: `${text.length > 220 ? `${text.slice(0, 220)}…` : text || `Alert ${name}`}${rows.length > 1 ? ` (${rows.length} places)` : ""}`,
      link: runbook?.startsWith("https://") ? runbook : null,
    };
  });
}

export function buildHome(inp: Inputs, now = new Date()) {
  const { prom } = inp;
  const workloads = workloadsFrom(prom.workloads ?? []);
  const byWorkload = new Map<string, OpenFinding[]>();
  for (const f of inp.findings ?? []) for (const w of f.workloads) byWorkload.set(w, [...(byWorkload.get(w) ?? []), f]);

  const apps = inp.page.apps.map((a) => appFrom(a, inp, workloads, byWorkload));
  const listed = new Set(inp.page.apps.map((a) => a.workload));
  const background = [...workloads.values()]
    .filter((w) => !listed.has(w.id) && w.want > 0)
    .map((w) => {
      const [namespace, , name] = w.id.split("/") as [string, string, string];
      return { name, namespace, want: w.want, ready: Number.isNaN(w.ready) ? 0 : w.ready };
    })
    .sort((a, b) => Number(b.ready < b.want) - Number(a.ready < a.want) || a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));

  // Nodes
  const by = (rows: Sample[] | undefined, label: string) => new Map((rows ?? []).map((s) => [(s.metric[label] ?? "").split(":")[0]!, num(s)]));
  const [cpu, memory, temperature, disk] = [by(prom.cpu, "instance"), by(prom.memory, "instance"), by(prom.temperature, "instance"), by(prom.disk, "node")];
  const info = new Map((prom.nodeInfo ?? []).map((s) => [s.metric.node!, s.metric]));
  const nodeByIp = new Map([...info].map(([n, m]) => [m.internal_ip ?? "", n]));
  const planes = new Set((prom.controlPlanes ?? []).map((s) => s.metric.node));
  const at = (m: Map<string, number>, k: string) => {
    const v = m.get(k);
    return v === undefined || !Number.isFinite(v) ? null : Math.round(v);
  };
  const nodes = (prom.nodes ?? [])
    .map((s) => {
      const name = s.metric.node!;
      const ip = info.get(name)?.internal_ip ?? "";
      return { name, ready: num(s) === 1, controlPlane: planes.has(name), cpu: at(cpu, ip), memory: at(memory, ip), disk: at(disk, name), temperature: at(temperature, ip) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  // Lab health, one line each
  const unknown = (key: HealthLine["key"], title: string): HealthLine => ({ key, level: "unknown", title, text: "No numbers from Prometheus" });
  const health: HealthLine[] = [];
  const notReady = nodes.filter((n) => !n.ready).map((n) => n.name);
  const version = [...new Set([...info.values()].map((m) => m.kubelet_version?.replace(/^v/, "")))].filter(Boolean).join(" and ");
  health.push(
    nodes.length === 0
      ? unknown("nodes", "Nodes")
      : { key: "nodes", level: notReady.length ? "bad" : "ok", title: `${nodes.length - notReady.length} of ${nodes.length} nodes ready`, text: notReady.length ? `Not ready: ${few(notReady)}` : `Kubernetes ${version}` },
  );

  const vol = Object.fromEntries((prom.volumes ?? []).map((s) => [s.metric.state, num(s)])) as Record<string, number | undefined>;
  const attached = (vol.healthy ?? 0) + (vol.degraded ?? 0) + (vol.faulted ?? 0);
  const fullest = [...disk].sort((a, b) => b[1] - a[1])[0];
  health.push(
    attached === 0
      ? unknown("volumes", "Volumes")
      : {
          key: "volumes",
          level: vol.faulted ? "bad" : vol.degraded ? "warn" : "ok",
          title: `${vol.healthy ?? 0} of ${attached} volumes in use are healthy`,
          text: vol.faulted ? `${vol.faulted} faulted` : vol.degraded ? `${vol.degraded} rebuilding or short of a copy` : fullest ? `Fullest disk ${Math.round(fullest[1])}%, on ${fullest[0]}` : "",
        },
  );

  const key = (s: Sample) => `${s.metric.namespace}/${s.metric.cluster}`;
  const up = new Map((prom.databasesUp ?? []).map((s) => [key(s), num(s)]));
  const seen = (prom.databasesSeen ?? []).map(key);
  const dbDown = prom.databasesUp ? seen.filter((k) => up.get(k) !== 1).map((k) => k.split("/")[1]!) : [];
  health.push(
    seen.length === 0 || !prom.databasesUp
      ? unknown("databases", "Databases")
      : { key: "databases", level: dbDown.length ? "bad" : "ok", title: `${seen.length - dbDown.length} of ${seen.length} databases healthy`, text: dbDown.length ? `Not answering: ${few(dbDown)}` : "Every copy answers" },
  );

  const backup = new Map((prom.backups ?? []).map((s) => [key(s), num(s) * 1000]));
  // Daily backups, so 30 hours is one missed.
  const late = seen.filter((k) => now.getTime() - (backup.get(k) ?? 0) > 30 * HOUR).map((k) => k.split("/")[1]!);
  const oldest = Math.min(...backup.values());
  health.push(
    backup.size === 0 || seen.length === 0
      ? unknown("backups", "Database backups")
      : { key: "backups", level: late.length ? "bad" : "ok", title: late.length ? `${plural(late.length, "database")} not backed up in time` : "All databases backed up", text: late.length ? few(late) : `The oldest backup is ${Math.round((now.getTime() - oldest) / HOUR)} h old` },
  );

  const silent = [...new Set((prom.probes ?? []).filter((s) => num(s) !== 1).map((s) => PROBE_NAMES[s.metric.target ?? ""] ?? s.metric.target ?? "?"))];
  health.push(
    !prom.probes?.length
      ? unknown("network", "Network")
      : { key: "network", level: silent.length ? "bad" : "ok", title: silent.length ? "Part of the network is not answering" : "Network answering", text: silent.length ? few(silent) : "DNS, DHCP, gateway, NAS and switches" },
  );

  // What needs a look
  const attention: Attention[] = [];
  const add = (level: Attention["level"], title: string, text: string, link: string | null = null) => attention.push({ level, title, text, link });
  if (inp.pageError) add("warn", "The start page's settings have a mistake", inp.pageError);
  const failed = (Object.keys(QUERIES) as QueryName[]).filter((q) => !prom[q]);
  if (failed.length === Object.keys(QUERIES).length) add("bad", "Prometheus is not answering", "Live status is missing until it is back.");
  else if (failed.length) add("warn", "Some live numbers are missing", `Prometheus did not answer: ${few(failed)}.`);
  if (!inp.findings) add("bad", "Atlas can't read its database", "Flaws are missing until it is back.");
  for (const a of apps) if (a.status === "down") add("bad", a.workload ? `${a.name} is not running` : `${a.name} is not answering`, a.statusText);
  // Prometheus knows the others, so this one was renamed or removed.
  for (const a of apps) if (a.workload && a.status === "unknown" && workloads.size > 0) add("warn", `${a.name} can't be found`, `Nothing called ${a.workload} in the cluster.`);
  for (const h of health) {
    if (h.level === "bad" || h.level === "warn") add(h.level, h.title, h.text);
  }
  attention.push(...alertItems(inp, nodeByIp));
  const fs = inp.findings ?? [];
  const kev = fs.filter((f) => f.kev).length;
  const overdue = fs.filter((f) => (f.overdueDays ?? 0) > 0).length;
  if (kev) add("bad", `${plural(kev, "finding")} known to be exploited`, "Attackers already use these flaws.", "/security?p=P1");
  if (overdue) add("warn", `${plural(overdue, "finding")} past the target time`, "A fix is out and the time to apply it has passed.", "/security?g=update,rebuild");
  const dbAge = inp.trivyDatabase ? (now.getTime() - new Date(inp.trivyDatabase).getTime()) / HOUR : null;
  if (dbAge !== null && dbAge > 30) add("warn", `The list of known flaws is ${Math.round(dbAge)} hours old`, "Trivy has not published a newer one. Flaws found since then don't show.", "/security");
  const readAge = inp.collector ? (now.getTime() - new Date(inp.collector).getTime()) / HOUR : null;
  if (inp.findings && (readAge === null || readAge > 3)) add("warn", "Atlas has stopped reading scan results", readAge === null ? "No successful run found." : `Last read ${Math.round(readAge)} hours ago.`, "/security");
  const renewals = (prom.renewals ?? []).map((s) => ({ item: s.metric.item ?? "?", days: Math.floor(num(s)) })).sort((a, b) => a.days - b.days);
  for (const r of renewals) if (r.days < 30) add(r.days < 7 ? "bad" : "warn", r.days < 0 ? `${r.item} has expired` : `${r.item} expires in ${plural(r.days, "day")}`, "It has to be renewed by hand.");
  attention.sort((a, b) => Number(b.level === "bad") - Number(a.level === "bad"));

  const count = (pred: (f: OpenFinding) => boolean) => fs.reduce((n, f) => n + Number(pred(f)), 0);
  return {
    at: now.toISOString(),
    attention,
    apps,
    groups: inp.page.groups,
    background,
    health,
    nodes,
    security: inp.findings
      ? { kev, p2: count((f) => f.priority === "P2"), overdue, fix: count((f) => f.group !== "none"), update: count((f) => f.group === "update"), rebuild: count((f) => f.group === "rebuild"), waiting: count((f) => f.group === "waiting") }
      : null,
    renewal: renewals[0] ? { ...renewals[0], name: renewalName(renewals[0].item) } : null,
    updates: inp.updates ? { ...inp.updates.counts, stale: now.getTime() - Date.parse(inp.updates.github) > 3 * HOUR } : null,
  };
}
export type Home = ReturnType<typeof buildHome>;
