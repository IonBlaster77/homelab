// The Hardware page: servers, their disks and how worn they are, the NAS and
// the network gear. Live values from Prometheus, lines from the collector's
// saved history. Device names, icons and addresses come from the start page's
// settings, so they are kept in one place.
import type { Point } from "../collector/history.ts";
import type { Nas, NasCopy } from "../collector/nas.ts";
import type { Sample } from "../collector/prom.ts";
import { by, host, iconOf, list, missingNotice, num, only, plural, round, type Notice, type Rows, type SavedHistory, type Tone } from "./lab.ts";
import type { AppEntry } from "./start-page.ts";

const ERRORS = "MediaErrors|Reallocated_Sector_Ct|Reallocate_NAND_Blk_Cnt";
const HEAT = "Temperature|Temperature_Celsius|Airflow_Temperature_Cel|Temperature_Internal";

export const HARDWARE_QUERIES = {
  nodes: 'max by (node) (kube_node_status_condition{condition="Ready",status="true"})',
  nodeInfo: "group by (node, internal_ip) (kube_node_info)",
  controlPlanes: 'group by (node) (kube_node_role{role="control-plane"})',
  cpu: '100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[10m])))',
  cores: 'count by (instance) (node_cpu_seconds_total{mode="idle"})',
  memory: "max by (instance) (100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))",
  memoryTotal: "max by (instance) (node_memory_MemTotal_bytes)",
  temperature: 'max by (instance) (node_hwmon_temp_celsius{chip=~".*coretemp.*"})',
  boot: "max by (instance) (node_boot_time_seconds)",
  model: "group by (instance, product_version, product_name) (node_dmi_info)",
  storage: "100 * sum by (node) (longhorn_disk_usage_bytes) / sum by (node) (longhorn_disk_capacity_bytes)",
  diskUsed: "max by (node, disk) (longhorn_disk_usage_bytes)",
  diskSize: "max by (node, disk) (longhorn_disk_capacity_bytes)",
  diskFacts: `max by (node, disk, attribute) (longhorn_disk_health_attribute_raw{attribute=~"PercentageUsed|Percent_Lifetime_Remain|PowerOnHours|Power_On_Hours|${HEAT}|${ERRORS}"})`,
  diskHealth: "min by (node, disk) (longhorn_disk_health)",
  diskModels: 'group by (instance, device, model) (node_disk_info{device=~"nvme0n1|sda"})',
  volumes: 'count by (node) (longhorn_volume_state{state="attached"} == 1)',
  nas: 'max by (persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes{persistentvolumeclaim="media-nfs"})',
  nasUsed: 'max by (persistentvolumeclaim) (kubelet_volume_stats_used_bytes{persistentvolumeclaim="media-nfs"})',
  rosInfo: "group by (device, model, installed) (routeros_patch_info)",
  rosOk: "min by (device) (routeros_stats_success)",
  rosCpu: "max by (device) (routeros_system_cpu_load)",
  rosMemory: "max by (device) (100 * (1 - routeros_system_memory_free_bytes / routeros_system_memory_total_bytes))",
  rosUptime: "max by (device) (routeros_system_uptime_seconds)",
  rosTemperature: 'max by (device) (routeros_health_temperature_celsius{sensor="cpu-temperature"})',
  rosFans: "max by (device, fan) (routeros_health_fan_rpm)",
  rosPower: "min by (device, psu) (routeros_health_psu_ok)",
  rosPowerMonth: "max by (device, psu) (max_over_time(routeros_health_psu_ok[30d]))",
  wifi: "group by (name) (unpoller_device_info)",
  wifiAlive: "max by (name) (changes(unpoller_device_uptime_seconds[1h]))",
} as const;
export type HardwareRows = Rows<typeof HARDWARE_QUERIES>;

const DAY = 86_400_000;

export interface Server {
  name: string;
  ready: boolean;
  controlPlane: boolean;
  model: string | null;
  cpu: number | null;
  cores: number | null;
  memory: number | null;
  /** GB fitted; the system reports a little less than that. */
  memoryGb: number | null;
  storage: number | null;
  temperature: number | null;
  upDays: number | null;
  volumes: number | null;
  lines: { cpu: Point[]; memory: Point[]; temperature: Point[] };
}
export interface Disk {
  id: string;
  node: string;
  kind: "Fast disk" | "Disk";
  model: string;
  full: number | null;
  temperature: number | null;
  /** Years switched on. */
  years: number | null;
  /** Part of the rated life used, in percent; null if the disk doesn't say. */
  used: number | null;
  /** GB written on a usual day. */
  perDay: number | null;
  /** Months of rated life left at that pace. */
  monthsLeft: number | null;
  errors: number;
  healthy: boolean;
  line: Point[];
}
export interface Gear {
  name: string;
  about: string;
  icon: string | null;
  url: string;
  tone: Tone;
  text: string;
  facts: [string, string][];
  note: string | null;
}

const BRANDS: [RegExp, string][] = [[/toshiba/i, "Toshiba"], [/samsung/i, "Samsung"], [/^CT\d/, "Crucial"], [/intel/i, "Intel"], [/sandisk/i, "SanDisk"], [/^WD/, "WD"], [/kingston/i, "Kingston"]];
/** "ABC256 TOSHIBA" -> "Toshiba ABC256". */
export function diskName(model: string | undefined): string {
  if (!model) return "Unknown disk";
  const clean = model.replaceAll("_", " ").trim();
  const brand = BRANDS.find(([re]) => re.test(clean))?.[1];
  return brand ? `${brand} ${clean.replace(new RegExp(`\\b${brand}\\b`, "i"), "").replace(/\s+/g, " ").trim()}` : clean;
}

/** Fitted memory: the next usual size above what the system can use. */
export const fitted = (bytes: number) => [4, 8, 12, 16, 24, 32, 48, 64, 96, 128].find((g) => g >= bytes / 2 ** 30) ?? Math.round(bytes / 2 ** 30);

/**
 * GB written on a usual day: the middle one of the last seven full days, so a
 * single storage move doesn't raise a false alarm. Null under three days.
 */
export function usualDay(written: Point[]): number | null {
  const daily = written.slice(1).map((p, i) => p[1] - written[i]![1]).filter((d) => d > 0).slice(-7).sort((a, b) => a - b);
  return daily.length < 3 ? null : Math.round(daily[Math.floor(daily.length / 2)]!);
}

/** From what this disk has used so far for everything ever written to it. */
export function monthsLeft(used: number | null, written: number | undefined, perDay: number | null): number | null {
  if (!used || !written || !perDay) return null;
  return Math.max(0, Math.round(((100 - used) * (written / used)) / perDay / 30.4));
}

export const leftText = (months: number) => (months < 1 ? "Less than a month" : months < 18 ? `About ${plural(months, "month")}` : `About ${Math.round(months / 12)} years`);
const upText = (seconds: number) => (seconds >= 2 * 86_400 ? `${Math.floor(seconds / 86_400)} days` : seconds >= 86_400 ? "1 day" : plural(Math.floor(seconds / 3600), "hour"));

function disksFrom(rows: HardwareRows, history: SavedHistory | null, ipOf: Map<string, string>): Disk[] {
  const facts = new Map<string, Map<string, number>>();
  const key = (s: Sample) => `${s.metric.node} ${s.metric.disk}`;
  for (const s of rows.diskSize ?? []) facts.set(key(s), new Map());
  for (const s of rows.diskFacts ?? []) facts.get(key(s))?.set(s.metric.attribute ?? "", num(s));
  const keyed = (r: Sample[] | undefined) => new Map((r ?? []).map((s) => [key(s), num(s)]));
  const [used, size, health] = [keyed(rows.diskUsed), keyed(rows.diskSize), keyed(rows.diskHealth)];
  const seen = new Map<string, number>();
  return [...facts].map(([id, f]) => {
    const node = id.split(" ")[0]!;
    const fast = f.has("PercentageUsed");
    const pick = (names: string) => names.split("|").map((n) => f.get(n)).find((v) => v !== undefined);
    const model = rows.diskModels?.find((s) => host(s.metric.instance) === ipOf.get(node) && s.metric.device === (fast ? "nvme0n1" : "sda"))?.metric.model;
    const life = pick("PercentageUsed|Percent_Lifetime_Remain") ?? null;
    const written = history?.data.written?.[id] ?? [];
    const perDay = usualDay(written);
    const hours = pick("PowerOnHours|Power_On_Hours");
    const name = `${node}-${fast ? "fast" : "disk"}`;
    seen.set(name, (seen.get(name) ?? 0) + 1);
    return {
      id: seen.get(name)! > 1 ? `${name}-${seen.get(name)}` : name,
      node,
      kind: fast ? ("Fast disk" as const) : ("Disk" as const),
      model: diskName(model),
      full: round((100 * (used.get(id) ?? NaN)) / (size.get(id) ?? NaN)),
      temperature: round(pick(HEAT)),
      years: hours === undefined ? null : Math.round((hours / 8766) * 10) / 10,
      used: life,
      perDay,
      monthsLeft: monthsLeft(life, written.at(-1)?.[1], perDay),
      errors: ERRORS.split("|").reduce((n, a) => n + (f.get(a) ?? 0), 0),
      healthy: health.get(id) !== 0,
      line: history?.data.wear?.[id] ?? [],
    };
  }).sort((a, b) => (b.used ?? -1) - (a.used ?? -1) || a.id.localeCompare(b.id));
}

function gearFrom(inp: HardwareInputs): Gear[] {
  const { rows } = inp;
  return inp.devices.filter((d) => d.name !== "NAS").map((d): Gear => {
    const base = { name: d.name, about: d.about, icon: iconOf(d), url: d.url };
    const answer = inp.checks.get(d.name);
    const up = answer?.length ? answer.every((s) => num(s) === 1) : null;
    // Matched by model: "MikroTik CCR1036" and "CCR1036-8G-2S+".
    const info = rows.rosInfo?.find((s) => d.about.includes((s.metric.model ?? "?").split("-")[0]!))?.metric;
    const dev = info?.device;
    if (d.name === "UniFi") {
      const aps = (rows.wifi ?? []).map((s) => s.metric.name ?? "");
      const alive = by(rows.wifiAlive, "name");
      const n = aps.filter((a) => (alive.get(a) ?? 0) > 0).length;
      const known = aps.length > 0 && rows.wifiAlive !== undefined;
      return { ...base, name: "Access points", tone: !known ? "off" : n < aps.length ? "warn" : "ok", text: known ? `${n} of ${aps.length} connected` : "No numbers from Prometheus", facts: [], note: null };
    }
    if (up === false) return { ...base, tone: "bad", text: "Not answering", facts: [], note: null };
    if (!dev) return { ...base, tone: up ? "ok" : "off", text: up ? "Answers. Shares nothing else." : "No numbers from Prometheus", facts: [], note: null };
    const at = (k: "rosCpu" | "rosMemory" | "rosUptime" | "rosTemperature") => by(rows[k], "device").get(dev);
    const fans = (rows.rosFans ?? []).filter((s) => s.metric.device === dev).map(num);
    const power = (rows.rosPower ?? []).filter((s) => s.metric.device === dev);
    const on = power.filter((s) => num(s) === 1).length;
    const [temp, cpu, mem, uptime] = [at("rosTemperature"), at("rosCpu"), at("rosMemory"), at("rosUptime")];
    const stopped = fans.filter((f) => f === 0).length;
    const text = [temp !== undefined && `${Math.round(temp)}°C`, cpu !== undefined && `CPU ${Math.round(cpu)}%`, power.length > 1 ? `${on} of ${power.length} power supplies` : fans.length > 0 && (stopped ? `${plural(stopped, "fan")} stopped` : "fans spin")].filter(Boolean).join(", ");
    const facts: [string, string][] = [["Model", info?.model ?? "?"]];
    if (uptime !== undefined) facts.push(["Running for", upText(uptime)]);
    if (cpu !== undefined) facts.push(["CPU", `${Math.round(cpu)}%`]);
    if (mem !== undefined) facts.push(["Memory", `${Math.round(mem)}%`]);
    if (temp !== undefined) facts.push(["Temperature", `${Math.round(temp)}°C`]);
    if (fans.length) facts.push(["Fans", `${list(fans.map((f) => f.toLocaleString("en-AU")))} rpm`]);
    if (power.length > 1) facts.push(["Power supplies", `${on} of ${power.length} have power`]);
    if (info?.installed) facts.push(["RouterOS", info.installed]);
    return { ...base, tone: stopped ? "warn" : "ok", text, facts, note: power.length > 1 && on < power.length ? "If the working supply fails, everything behind this device goes offline. Connect power to the second one, if the supply itself works." : null };
  });
}

export interface HardwareInputs {
  rows: HardwareRows;
  /** Start page entries in the "Devices" group, and the answers to their checks. */
  devices: AppEntry[];
  checks: Map<string, Sample[]>;
  history: SavedHistory | null;
  /** What the NAS said about itself; null until Atlas has a login for it. */
  nas?: NasCopy | null;
}

/** Without a fresh answer for this long, the page says so. */
const NAS_OLD = 3 * 3_600_000;
/** How full a folder is: against its own limit, or unknown without one. */
function sharesFrom(nas: Nas) {
  const left = nas.space ? nas.space.total - nas.space.used : null;
  return nas.shares.map((s) => {
    const own = s.limit === null ? null : Math.max(0, s.limit - s.used);
    // A limit promises nothing if the whole NAS is fuller than that.
    return { ...s, full: s.limit === null ? null : Math.round((100 * s.used) / s.limit), free: own === null ? left : left === null ? own : Math.min(own, left) };
  });
}
function nasNotices(copy: NasCopy | null | undefined, now: Date): Notice[] {
  if (!copy) return [];
  const out: Notice[] = [];
  for (const s of copy.data ? sharesFrom(copy.data) : [])
    if ((s.full ?? 0) >= 90) out.push({ tone: s.full! >= 95 ? "bad" : "warn", kind: "full", title: `The ${s.name} folder is almost full`, text: `${s.full}% of its limit on the NAS. At the limit, nothing more can be saved in it.`, open: null });
  if (copy.data && !copy.data.healthy) out.push({ tone: "bad", kind: "disk", title: "The NAS's storage is not healthy", text: "It no longer calls its storage normal. Look at it in Storage Manager.", open: null });
  for (const d of copy.data?.disks ?? []) if (!d.healthy) out.push({ tone: "bad", kind: "disk", title: `${d.name} in the NAS reports a problem`, text: "Look at it in Storage Manager.", open: null });
  if (!copy.ok && (!copy.at || now.getTime() - Date.parse(copy.at) > NAS_OLD)) out.push({ tone: "warn", kind: "missing", title: "The NAS's folders could not be read", text: copy.data ? "Their sizes are from before." : "Their sizes are missing.", open: null });
  return out;
}

export function buildHardware(inp: HardwareInputs, now = new Date()) {
  const { rows, history } = inp;
  const ipOf = new Map((rows.nodeInfo ?? []).map((s) => [s.metric.node!, s.metric.internal_ip ?? ""]));
  const planes = new Set((rows.controlPlanes ?? []).map((s) => s.metric.node));
  const ip = { cpu: by(rows.cpu, "instance"), cores: by(rows.cores, "instance"), memory: by(rows.memory, "instance"), total: by(rows.memoryTotal, "instance"), temperature: by(rows.temperature, "instance"), boot: by(rows.boot, "instance") };
  const [storage, volumes] = [by(rows.storage, "node"), by(rows.volumes, "node")];
  const servers = (rows.nodes ?? []).map((s): Server => {
    const name = s.metric.node!;
    const a = ipOf.get(name) ?? "";
    const dmi = rows.model?.find((m) => host(m.metric.instance) === a)?.metric;
    const boot = ip.boot.get(a);
    const total = ip.total.get(a);
    return {
      name,
      ready: num(s) === 1,
      controlPlane: planes.has(name),
      model: dmi?.product_version || dmi?.product_name || null,
      cpu: round(ip.cpu.get(a)),
      cores: round(ip.cores.get(a)),
      memory: round(ip.memory.get(a)),
      memoryGb: total === undefined ? null : fitted(total),
      storage: round(storage.get(name)),
      temperature: round(ip.temperature.get(a)),
      upDays: boot === undefined ? null : Math.max(0, Math.floor((now.getTime() - boot * 1000) / DAY)),
      volumes: round(volumes.get(name)) ?? (rows.volumes ? 0 : null),
      lines: { cpu: history?.data.cpu?.[a] ?? [], memory: history?.data.memory?.[a] ?? [], temperature: history?.data.temperature?.[a] ?? [] },
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const disks = disksFrom(rows, history, ipOf);
  const gear = gearFrom(inp);
  const nasEntry = inp.devices.find((d) => d.name === "NAS");
  const nasAnswer = inp.checks.get("NAS");
  const nas = nasEntry ? { about: nasEntry.about, icon: iconOf(nasEntry), url: nasEntry.url, up: nasAnswer?.length ? nasAnswer.every((s) => num(s) === 1) : null, used: only(rows.nasUsed), total: only(rows.nas), shares: inp.nas?.data ? sharesFrom(inp.nas.data) : null, disks: inp.nas?.data?.disks ?? null, at: inp.nas?.at ?? null } : null;

  const notices: Notice[] = missingNotice(HARDWARE_QUERIES, rows);
  const down = servers.filter((s) => !s.ready);
  for (const s of down) notices.push({ tone: "bad", kind: "down", title: `${s.name} is not ready`, text: "Kubernetes can't use this server.", open: `server-${s.name}` });
  if (nas?.up === false) notices.push({ tone: "bad", kind: "down", title: "The NAS is not answering", text: "Media and backups live there.", open: null });
  if (nas) notices.push(...nasNotices(inp.nas, now));
  for (const g of gear) if (g.tone === "bad") notices.push({ tone: "bad", kind: "down", title: `${g.name} is not answering`, text: g.about, open: null });
  for (const d of disks) {
    const where = `${d.kind.toLowerCase()} in ${d.node}`;
    if (!d.healthy) notices.push({ tone: "bad", kind: "disk", title: `The ${where} reports a failure`, text: "Its own health check failed. Plan to replace it now.", open: `disk-${d.id}` });
    else if (d.errors) notices.push({ tone: "warn", kind: "disk", title: `The ${where} has errors`, text: `${plural(d.errors, "error")} counted by the disk itself.`, open: `disk-${d.id}` });
    if ((d.used ?? 0) >= 80 || (d.monthsLeft ?? Infinity) < 18)
      notices.push({ tone: (d.used ?? 0) >= 90 || (d.monthsLeft ?? Infinity) < 6 ? "warn" : "off", kind: "disk", title: `Plan for a new disk in ${d.node}`, text: `Its ${d.kind.toLowerCase()} has used ${d.used}% of its rated life.${d.monthsLeft === null ? "" : ` ${leftText(d.monthsLeft)} left at the usual pace.`}`, open: `disk-${d.id}` });
  }
  for (const s of servers) if ((s.temperature ?? 0) >= 90) notices.push({ tone: "warn", kind: "heat", title: `${s.name} runs hot`, text: `${s.temperature}°C right now.`, open: `server-${s.name}` });
  for (const g of gear) {
    if (g.tone === "warn" && g.name !== "Access points") notices.push({ tone: "warn", kind: "heat", title: `A fan in the ${g.name.toLowerCase()} has stopped`, text: g.text, open: `gear-${g.name}` });
    const off = g.facts.find(([k]) => k === "Power supplies");
    if (g.note && off) {
      const dev = rows.rosInfo?.find((s) => g.about.includes((s.metric.model ?? "?").split("-")[0]!))?.metric.device;
      // Never on in the last 30 days: an unused socket, not news.
      const old = (rows.rosPowerMonth ?? []).some((s) => s.metric.device === dev && num(s) === 0);
      notices.push({ tone: old ? "off" : "warn", kind: "power", title: `The ${g.name.toLowerCase()} runs on one power supply`, text: old ? "The other one has had no power for at least 30 days." : "The other one lost power in the last 30 days.", open: `gear-${g.name}` });
    }
  }
  const sum = (f: (s: Server) => number | null) => servers.reduce((n, s) => n + (f(s) ?? 0), 0);
  const share = (f: (s: Server) => number | null, of: (s: Server) => number | null) => round(sum((s) => (f(s) ?? 0) * (of(s) ?? 0)) / sum(of));
  const answers = [nas?.up, ...gear.map((g) => g.tone !== "bad" && g.tone !== "off")].every(Boolean);
  return {
    at: now.toISOString(),
    headline: !servers.length ? "No numbers about the servers" : down.length ? `${down.length} of ${plural(servers.length, "server")} ${down.length === 1 ? "is" : "are"} not ready` : `All ${servers.length} servers are ready`,
    summary: servers.length && answers ? "The NAS, router and switches answer too." : "",
    notices,
    servers,
    totals: { cores: sum((s) => s.cores), cpu: share((s) => s.cpu, (s) => s.cores), memoryGb: sum((s) => s.memoryGb), memory: share((s) => s.memory, (s) => s.memoryGb) },
    disks,
    nas,
    gear,
    historyAt: history?.at ?? null,
  };
}
export type Hardware = ReturnType<typeof buildHardware>;
