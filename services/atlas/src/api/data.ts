// The Data page: every database with its last backup, storage per server, the
// volumes that are full or growing, backups, and the other stores. All from
// Prometheus.
import { appFor, by, iconOf, list, missingNotice, num, only, plural, title, type Notice, type Rows, type Tone } from "./lab.ts";
import { bytesText } from "./network.ts";
import type { AppEntry } from "./start-page.ts";

const POD = '"cluster", "$1", "pod", "(.+)-[0-9]+"';

export const DATA_QUERIES = {
  // Every database seen in the last day, so one that vanishes still counts.
  seen: "count by (namespace, cluster) (last_over_time(cnpg_collector_up[1d]))",
  up: "min by (namespace, cluster) (cnpg_collector_up)",
  copies: "count by (namespace, cluster) (cnpg_collector_up == 1)",
  version: "group by (namespace, cluster, full) (cnpg_collector_postgres_version)",
  size: `max by (namespace, cluster) (label_replace(sum by (namespace, pod, instance) (cnpg_pg_database_size_bytes), ${POD}))`,
  lag: `max by (namespace, cluster) (label_replace(cnpg_pg_replication_lag, ${POD}))`,
  backup: `max by (namespace, cluster) (label_replace(barman_cloud_cloudnative_pg_io_last_available_backup_timestamp, ${POD}))`,
  leads: "max by (namespace, pod) (cnpg_pg_replication_in_recovery) == 0",
  places: 'group by (namespace, pod, node) (kube_pod_info{pod=~".+-[0-9]+"})',
  nodes: "group by (node) (kube_node_info)",
  storage: "100 * sum by (node) (longhorn_disk_usage_bytes) / sum by (node) (longhorn_disk_capacity_bytes)",
  health: "group by (pvc_namespace, pvc, state) (longhorn_volume_robustness == 1)",
  state: "group by (pvc_namespace, pvc, state) (longhorn_volume_state == 1)",
  growth: "topk(6, sum by (pvc_namespace, pvc) (longhorn_volume_actual_size_bytes) - sum by (pvc_namespace, pvc) (longhorn_volume_actual_size_bytes offset 7d))",
  // Not the NAS share: that is on the Hardware page.
  full: 'max by (namespace, persistentvolumeclaim) (100 * kubelet_volume_stats_used_bytes{persistentvolumeclaim!~".*nfs.*"} / kubelet_volume_stats_capacity_bytes)',
  room: "max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes)",
  jobs: 'max by (cronjob) (kube_cronjob_status_last_successful_time{cronjob=~"hourly-backup|daily-backup|weekly-backup|etcd-backup"})',
  redis: "max by (pod) (redis_up)",
  harbor: "max(harbor_statistics_total_storage_consumption)",
  harborImages: "max(harbor_statistics_total_repo_amount)",
} as const;
export type DataRows = Rows<typeof DATA_QUERIES>;

const HOUR = 3_600_000;

export interface Database {
  id: string;
  name: string;
  icon: string | null;
  healthy: boolean;
  version: string | null;
  size: number | null;
  sizeText: string | null;
  room: string | null;
  copies: number;
  /** Seconds the second copy is behind. */
  lag: number | null;
  node: string | null;
  backup: string | null;
  late: boolean;
}
export interface Volume {
  name: string;
  value: number;
  text: string;
}
export interface BackupLine {
  key: "databases" | "volumes" | "cluster";
  name: string;
  text: string;
  tone: Tone;
  at: string | null;
}

const KNOWN: Record<string, string> = {
  kea: "Kea (DHCP)",
  matrix: "Matrix",
  "rustfs-data": "RustFS (backup store)",
  "storage-loki-0": "Loki (logs)",
  "data-clickhouse-0": "ClickHouse (Langfuse)",
  "data-trivy-server-0": "Trivy",
  "harbor-registry": "Harbor (images)",
};
/** "arr-dashboard-pg17" and "sonarr-db" -> the app's name. */
function databaseName(cluster: string, apps: AppEntry[]) {
  const slug = cluster.replace(/-(db|pg\d+)$/, "");
  const app = appFor(apps, slug);
  return { name: KNOWN[slug] ?? app?.name ?? title(slug.replaceAll("-", " ")), icon: iconOf(app) };
}
export function volumeName(namespace: string, pvc: string, apps: AppEntry[]): string {
  const known = KNOWN[pvc];
  if (known) return known;
  const db = /^(.+-(?:db|pg\d+))-\d+$/.exec(pvc);
  if (db && !pvc.startsWith("prometheus-")) return `${databaseName(db[1]!, apps).name} database`;
  const prom = /^prometheus-.*-(\d+)$/.exec(pvc);
  if (prom) return `Prometheus (metrics) ${Number(prom[1]) + 1}`;
  // The app the name starts with; one namespace can hold many.
  const app = apps.find((a) => a.workload?.split("/")[0] === namespace && pvc.startsWith(a.workload.split("/")[2]!));
  return app?.name ?? title(pvc.replace(/-(data|config)(-\d+)?$/, "").replaceAll("-", " "));
}

export function buildData(inp: { rows: DataRows; apps: AppEntry[] }, now = new Date()) {
  const { rows, apps } = inp;
  const keyed = (r: DataRows[keyof DataRows]) => new Map((r ?? []).map((s) => [`${s.metric.namespace}/${s.metric.cluster}`, num(s)]));
  const [up, copies, size, lag, backup] = [keyed(rows.up), keyed(rows.copies), keyed(rows.size), keyed(rows.lag), keyed(rows.backup)];
  const nodeOf = new Map((rows.places ?? []).map((s) => [`${s.metric.namespace}/${s.metric.pod}`, s.metric.node ?? null]));
  const leader = new Map((rows.leads ?? []).map((s) => [`${s.metric.namespace}/${(s.metric.pod ?? "").replace(/-\d+$/, "")}`, s.metric.pod ?? ""]));
  const room = new Map((rows.room ?? []).map((s) => [`${s.metric.namespace}/${s.metric.persistentvolumeclaim}`, num(s)]));
  const databases = (rows.seen ?? []).map((s): Database => {
    const id = `${s.metric.namespace}/${s.metric.cluster}`;
    const pod = leader.get(id);
    const b = backup.get(id);
    const gib = pod === undefined ? undefined : room.get(`${s.metric.namespace}/${pod}`);
    return {
      id: s.metric.cluster ?? "?",
      ...databaseName(s.metric.cluster ?? "?", apps),
      healthy: up.get(id) === 1,
      version: rows.version?.find((v) => v.metric.namespace === s.metric.namespace && v.metric.cluster === s.metric.cluster)?.metric.full ?? null,
      size: size.get(id) ?? null,
      sizeText: size.has(id) ? bytesText(size.get(id)!) : null,
      room: gib === undefined ? null : `${Math.round(gib / 2 ** 30)} GB`,
      copies: copies.get(id) ?? 0,
      lag: lag.has(id) ? Math.round(lag.get(id)!) : null,
      node: pod === undefined ? null : (nodeOf.get(`${s.metric.namespace}/${pod}`) ?? null),
      backup: b ? new Date(b * 1000).toISOString() : null,
      // Daily backups, so 30 hours is one missed.
      late: !!rows.backup && now.getTime() - (b ?? 0) * 1000 > 30 * HOUR,
    };
  }).sort((a, b) => Number(a.healthy) - Number(b.healthy) || Number(b.late) - Number(a.late) || (b.size ?? 0) - (a.size ?? 0));

  const notices: Notice[] = missingNotice(DATA_QUERIES, rows);
  const sick = rows.up ? databases.filter((d) => !d.healthy) : [];
  for (const d of sick) notices.push({ tone: "bad", kind: "database", title: `The ${d.name} database is not healthy`, text: `${plural(d.copies, "copy", "copies")} running.`, open: `db-${d.id}` });
  const late = databases.filter((d) => d.late);
  if (late.length) notices.push({ tone: "bad", kind: "backup", title: `${plural(late.length, "database")} not backed up in time`, text: list(late.map((d) => d.name)), open: late.length === 1 ? `db-${late[0]!.id}` : "databases" });

  const count = (r: DataRows[keyof DataRows], state: string) => (r ?? []).filter((s) => s.metric.state === state).length;
  const volumes = rows.health && rows.state ? { healthy: count(rows.health, "healthy"), degraded: count(rows.health, "degraded"), faulted: count(rows.health, "faulted"), detached: count(rows.state, "detached") } : null;
  const named = (state: string) => list((rows.health ?? []).filter((s) => s.metric.state === state).map((s) => volumeName(s.metric.pvc_namespace ?? "", s.metric.pvc ?? "?", apps)).slice(0, 4));
  if (volumes?.faulted) notices.push({ tone: "bad", kind: "volume", title: `${plural(volumes.faulted, "volume has", "volumes have")} failed`, text: named("faulted"), open: null });
  if (volumes?.degraded) notices.push({ tone: "warn", kind: "volume", title: `${plural(volumes.degraded, "volume is", "volumes are")} short of a copy`, text: `${named("degraded")}. Usually it rebuilds by itself.`, open: null });

  const full = (rows.full ?? []).map((s): Volume => ({ name: volumeName(s.metric.namespace ?? "", s.metric.persistentvolumeclaim ?? "?", apps), value: Math.round(num(s)), text: `${Math.round(num(s))}%` })).filter((v) => Number.isFinite(v.value)).sort((a, b) => b.value - a.value);
  for (const v of full) if (v.value >= 85) notices.push({ tone: v.value >= 95 ? "bad" : "warn", kind: "full", title: `${v.name} is ${v.value}% full`, text: "Make it bigger or clean it up before it fills.", open: null });

  const job = (n: string) => {
    const v = by(rows.jobs, "cronjob").get(n);
    return v ? new Date(v * 1000) : null;
  };
  // Twice the time between runs, and a bit.
  const line = (key: BackupLine["key"], name: string, text: string, at: Date | null, hours: number): BackupLine => {
    const old = at !== null && now.getTime() - at.getTime() > hours * HOUR;
    if (old) notices.push({ tone: "warn", kind: "backup", title: `${name}: the last backup is old`, text: `It should run ${key === "databases" ? "every day" : "every hour"}.`, open: null });
    return { key, name, text, at: at?.toISOString() ?? null, tone: at === null ? "off" : old ? "warn" : "ok" };
  };
  const oldest = databases.map((d) => d.backup).filter((b): b is string => b !== null).sort()[0];
  const backups: BackupLine[] = [
    { key: "databases", name: "Databases", text: "Every night, plus every change in between", at: oldest ?? null, tone: !oldest ? "off" : late.length ? "bad" : "ok" },
    line("volumes", "App volumes", "Hourly, daily and weekly to the NAS", job("hourly-backup"), 3),
    line("cluster", "Cluster state", "Hourly to the NAS", job("etcd-backup"), 3),
  ];

  const storage = [...by(rows.storage, "node")].map(([name, v]) => ({ name, full: Math.round(v) })).sort((a, b) => a.name.localeCompare(b.name));
  for (const s of storage) if (s.full >= 80) notices.push({ tone: s.full >= 90 ? "bad" : "warn", kind: "full", title: `Storage on ${s.name} is ${s.full}% full`, text: "New copies of volumes may not fit there.", open: null });

  const perNode = new Map<string, string[]>();
  for (const s of rows.nodes ?? []) perNode.set(s.metric.node ?? "?", []);
  for (const d of databases) if (d.node) perNode.set(d.node, [...(perNode.get(d.node) ?? []), d.name]);
  const spread = [...perNode].map(([name, dbs]) => ({ name, databases: dbs })).sort((a, b) => a.name.localeCompare(b.name));
  const most = [...spread].sort((a, b) => b.databases.length - a.databases.length)[0];
  // The same limit as the CNPGPrimariesConcentrated alert: more than one above an even spread.
  if (most && rows.nodes && most.databases.length > Math.ceil(spread.reduce((n, s) => n + s.databases.length, 0) / spread.length) + 1) notices.push({ tone: "off", kind: "spread", title: `${most.databases.length} databases are led from ${most.name}`, text: "If it restarts, all of them switch over at once.", open: "spread" });
  if (databases.length) notices.push({ tone: "off", kind: "restore", title: "No restore test on record", text: "Backups run, but Atlas knows of no test that one can be restored.", open: "restore" });
  const weight = { bad: 0, warn: 1, off: 2, ok: 3 };
  notices.sort((a, b) => weight[a.tone] - weight[b.tone]);

  const redis = (rows.redis ?? []).map(num);
  return {
    at: now.toISOString(),
    headline: !databases.length || !rows.up ? "No numbers about the databases" : sick.length ? `${sick.length} of ${plural(databases.length, "database")} ${sick.length === 1 ? "is" : "are"} not healthy` : `All ${databases.length} databases are healthy`,
    summary: !databases.length || !rows.backup ? "" : late.length ? `${plural(late.length, "database")} missed a backup.` : "Each was backed up in the last day.",
    notices,
    databases,
    spread,
    growth: (rows.growth ?? []).filter((s) => num(s) > 0).map((s): Volume => ({ name: volumeName(s.metric.pvc_namespace ?? "", s.metric.pvc ?? "?", apps), value: num(s), text: `+${bytesText(num(s))}` })),
    full: full.slice(0, 6),
    volumes,
    storage,
    backups,
    stores: {
      redis: redis.length ? { up: redis.filter((v) => v === 1).length, of: redis.length } : null,
      harbor: rows.harbor ? { size: bytesText(only(rows.harbor) ?? 0), images: only(rows.harborImages) } : null,
      rustfs: full.find((v) => v.name === KNOWN["rustfs-data"])?.value ?? null,
    },
  };
}
export type Data = ReturnType<typeof buildData>;
