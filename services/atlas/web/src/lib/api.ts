// Types and fetchers for the API (src/api/main.ts). Read-only.
export type Priority = "P1" | "P2" | "P3" | "P4";
export type Exposure = "internet" | "lan" | "internal";
export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";

/** What can be done about a finding (src/api/groups.ts). */
export type ActionGroup = "update" | "rebuild" | "waiting" | "none";

export interface Hold {
  reason: string;
  until: string;
  link: string;
  reviewBy: string;
}

export interface FindingRow {
  id: number;
  vulnId: string;
  severity: Severity;
  score: number | null;
  pkgName: string;
  image: string;
  fixedVersion: string;
  kev: boolean;
  epss: number | null;
  exposure: Exposure;
  workloads: string[];
  priority: Priority;
  dueAt: string | null;
  overdueDays: number | null;
  ageDays: number;
  group: ActionGroup;
  hold: Hold | null;
}

export interface Summary {
  total: number;
  byPriority: Partial<Record<Priority, number>>;
  bySeverity: Partial<Record<Severity, number>>;
  byExposure: Partial<Record<Exposure, number>>;
  kev: number;
  kevRansomware: number;
  fixable: number;
  byGroup: Partial<Record<ActionGroup, number>>;
  overdue: number;
  dueSoon: number;
  imagesWithP1P2: number;
  policy: { category: string; open: number; resolved7d: number }[];
  freshness: {
    /** When Atlas last read Trivy's results. */
    collector: string | null;
    oldestScan: string | null;
    oldestScanImage: string | null;
    /** When Trivy built its flaw database, and when our server fetched it. */
    database: string | null;
    databaseFetched: string | null;
    intel: string | null;
    exposure: string | null;
  };
}

export interface TrendPoint {
  day: string;
  open: Partial<Record<Severity, number>>;
  created: number;
  resolved: number;
}

export interface FindingDetail {
  finding: Record<string, unknown> & {
    id: number;
    vuln_id: string;
    severity: Severity;
    title: string | null;
    score: number | null;
    pkg_name: string;
    pkg_type: string | null;
    image_registry: string;
    image_repository: string;
    fixed_version: string;
    primary_link: string | null;
    links: string[] | null;
    published_at: string | null;
    first_seen_at: string;
    fix_available_at: string | null;
    fix_in_control_at: string | null;
    kev: boolean | null;
    kev_added_at: string | null;
    kev_due_at: string | null;
    kev_ransomware: boolean | null;
    kev_name: string | null;
    epss: number | null;
    epss_percentile: number | null;
    epss_date: string | null;
  };
  sightings: {
    namespace: string;
    workload_kind: string;
    workload_name: string;
    container: string;
    image_tag: string;
    image_digest: string;
    installed_version: string | null;
    first_seen_at: string;
    last_seen_at: string;
    active: boolean;
  }[];
  events: { type: string; at: string; details: Record<string, unknown> | null }[];
  exposure: { namespace: string; workload_kind: string; workload_name: string; exposure: Exposure; hosts: string[]; via: string[] }[];
  /** Null for a finding that is no longer open. */
  action: { group: ActionGroup; hold: Hold | null; dueAt: string | null; overdueDays: number | null } | null;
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
  homeOnly: boolean;
  workload: string | null;
  argo: string | null;
  findings: { open: number; p1p2: number; fix: number } | null;
}
export interface HealthLine {
  key: "nodes" | "volumes" | "databases" | "backups" | "network";
  level: "ok" | "warn" | "bad" | "unknown";
  title: string;
  text: string;
}
/** The start page (src/api/home.ts). */
export interface Home {
  at: string;
  attention: { level: "bad" | "warn"; title: string; text: string; link: string | null }[];
  apps: HomeApp[];
  groups: string[];
  background: { name: string; namespace: string; want: number; ready: number }[];
  health: HealthLine[];
  nodes: { name: string; ready: boolean; controlPlane: boolean; cpu: number | null; memory: number | null; disk: number | null; temperature: number | null }[];
  security: { kev: number; p2: number; overdue: number; fix: number; update: number; rebuild: number; waiting: number } | null;
  renewal: { item: string; name: string; days: number } | null;
  updates: { ready: number; work: number; checking: number; waiting: number; stale: boolean } | null;
}

/** The Updates page (src/api/updates.ts). */
export type UpdateGroup = "ready" | "work" | "checking" | "waiting";
export type Tone = "ok" | "warn" | "bad" | "off";
export interface UpdateFact {
  tone: Tone;
  kind: "check" | "restart" | "rebuild" | "flaws" | "wait" | "hand" | "undo" | "related";
  text: string;
}
export interface Update {
  number: number;
  name: string;
  about: string | null;
  icon: string | null;
  from: string | null;
  to: string | null;
  group: UpdateGroup;
  why: string;
  facts: UpdateFact[];
  openDays: number;
  url: string;
}
export interface Renewal {
  name: string;
  days: number;
  on: string;
}
export interface Updates {
  at: string;
  github: string | null;
  databaseDown: boolean;
  missing: string[];
  updates: Update[];
  counts: Record<UpdateGroup, number>;
  merged: { number: number; name: string; to: string | null; at: string; url: string }[];
  skipped: { number: number | null; name: string; to: string | null; url: string | null }[];
  lines: { key: string; name: string; icon: string | null; version: string | null; text: string; tone: Tone }[];
  nodes: { name: string; talos: string; kernel: string; kubernetes: string; containerd: string }[];
  renewals: { manual: Renewal[]; auto: number; stuck: Renewal[]; next: Renewal | null; domains: Renewal[] } | null;
}

export type Point = [number, number];
export interface Notice {
  tone: Tone;
  kind: "disk" | "power" | "heat" | "wifi" | "down" | "missing" | "restore" | "spread" | "backup" | "full" | "volume" | "database" | "secret" | "rule" | "waiting" | "key";
  title: string;
  text: string;
  open: string | null;
}
/** What every one of these pages starts with. */
export interface LabPage {
  at: string;
  headline: string;
  summary: string;
  notices: Notice[];
}
export interface Server {
  name: string;
  ready: boolean;
  controlPlane: boolean;
  model: string | null;
  cpu: number | null;
  cores: number | null;
  memory: number | null;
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
  years: number | null;
  used: number | null;
  perDay: number | null;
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
/** The Hardware page (src/api/hardware.ts). */
/** A shared folder: `full` is the share of its own limit in percent, null without one. Sizes in bytes. */
export interface NasShare {
  name: string;
  used: number;
  limit: number | null;
  full: number | null;
  free: number | null;
}
export interface Hardware extends LabPage {
  servers: Server[];
  totals: { cores: number; cpu: number | null; memoryGb: number; memory: number | null };
  disks: Disk[];
  nas: { about: string; icon: string | null; url: string; up: boolean | null; used: number | null; total: number | null; shares: NasShare[] | null; disks: { name: string; healthy: boolean; temperature: number | null }[] | null; at: string | null } | null;
  gear: Gear[];
  historyAt: string | null;
}
export interface AccessPoint {
  name: string;
  online: boolean | null;
  gone: string | null;
  used: boolean | null;
  clients: { name: string; signal: number }[];
}
/** The Network page (src/api/network.ts). */
export interface Network extends LabPage {
  internet: { up: boolean | null; week: number | null; down: string | null; upload: string | null; lines: { down: Point[]; up: Point[] } };
  path: { name: string; icon: string | null; link: { out: number | null; back: number | null } | null }[];
  nas: { out: number | null; back: number | null } | null;
  services: { name: string; about: string; icon: string | null; tone: Tone; week: number | null }[];
  bgp: { up: number; of: number } | null;
  networks: { name: string; id: number; text: string; quiet: boolean }[];
  wifi: AccessPoint[];
  wifiUrl: string | null;
  exposed: { name: string; icon: string | null; hosts: string[] }[] | null;
  tunnel: { up: boolean; requests: number | null; errors: number | null } | null;
  blocked: number | null;
  historyAt: string | null;
}
export interface Database {
  id: string;
  name: string;
  icon: string | null;
  healthy: boolean;
  version: string | null;
  sizeText: string | null;
  room: string | null;
  copies: number;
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
/** The Data page (src/api/data.ts). */
export interface Data extends LabPage {
  databases: Database[];
  spread: { name: string; databases: string[] }[];
  growth: Volume[];
  full: Volume[];
  volumes: { healthy: number; degraded: number; faulted: number; detached: number } | null;
  storage: { name: string; full: number }[];
  backups: { key: "databases" | "volumes" | "cluster"; name: string; text: string; tone: Tone; at: string | null }[];
  stores: { redis: { up: number; of: number } | null; harbor: { size: string; images: number | null } | null; rustfs: number | null };
}

export interface Rule {
  id: string;
  code: string | null;
  name: string;
  area: string;
  about: string;
  blocks: boolean | null;
  pass: number;
  fail: number;
  error: number;
  failing: { name: string; text: string; since: string }[];
}
/** The Compliance page (src/api/compliance.ts). */
export interface Compliance extends LabPage {
  score: number | null;
  history: Point[];
  fixed: number | null;
  areas: { name: string; pass: number; fail: number }[];
  rules: Rule[];
  exceptions: { name: string; reason: string; expires: string | null; late: boolean; rules: string[] }[] | null;
  secrets: { id: string; app: string; icon: string | null; image: string; severity: string; count: number; reach: string | null }[];
  certificates: { total: number; weak: { name: string; text: string; key: string }[]; servers: string[] } | null;
  quantum: { ready: string[]; waiting: string[] } | null;
}

export interface Site {
  name: string;
  on: boolean;
  kind: string;
  use: { searches: number; failed: number; downloads: number; ms: number } | null;
  /** Fails more than a fifth of its searches. */
  often: boolean;
}
/** The Media page (src/api/media.ts). */
export interface Media extends LabPage {
  playing: { answers: boolean; list: { title: string; text: string; note: string; percent: number | null; value: string; tone: Tone }[] } | null;
  now: { key: string; icon: string | null; title: string; text: string; value: string; tone: Tone; open: string | null }[];
  stuck: { title: string; text: string; app: string }[];
  queued: { key: string; title: string; total: number; names: string[] }[];
  library: { title: string; value: string; text: string }[];
  space: { used: number; total: number } | null;
  sites: Site[] | null;
  apps: { name: string; about: string; icon: string | null; url: string }[];
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export const api = {
  home: () => get<Home>("/api/home"),
  updates: () => get<Updates>("/api/updates"),
  hardware: () => get<Hardware>("/api/hardware"),
  network: () => get<Network>("/api/network"),
  data: () => get<Data>("/api/data"),
  media: () => get<Media>("/api/media"),
  compliance: () => get<Compliance>("/api/compliance"),
  summary: () => get<Summary>("/api/security/summary"),
  findings: () => get<FindingRow[]>("/api/security/findings"),
  trend: (days: number) => get<{ points: TrendPoint[]; liveSince: string | null }>(`/api/security/trend?days=${days}`),
  finding: (id: number) => get<FindingDetail>(`/api/security/findings/${id}`),
};
