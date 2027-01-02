// Security tab queries. Read-only: SELECTs only, over a connection that is
// read-only at the session level as well (db.ts).
import type { Pool } from "pg";
import { priorityOf, slaDays, type Exposure, type Priority } from "../collector/priority.ts";
import { actionFor, activeHolds, type ActionGroup, type Hold } from "./groups.ts";

const EXPOSURE_BY_RANK: Exposure[] = ["internal", "lan", "internet"];
const DAY = 86_400_000;

export interface OpenFinding {
  id: number;
  vulnId: string;
  severity: string;
  score: number | null;
  title: string | null;
  pkgName: string;
  pkgType: string | null;
  image: string;
  /** Trivy's link for the vulnerability (Aqua AVD), if any. */
  primaryLink: string | null;
  fixedVersion: string;
  /** Which scanners report it: trivy, grype or both. */
  scanners: string;
  firstSeenAt: string;
  fixAvailableAt: string | null;
  fixInControlAt: string | null;
  kev: boolean;
  kevAddedAt: string | null;
  kevRansomware: boolean;
  epss: number | null;
  epssPercentile: number | null;
  exposure: Exposure;
  /** namespace/Kind/name of active sightings. */
  workloads: string[];
  priority: Priority;
  slaDays: number;
  /** What can be done about it (groups.ts). */
  group: ActionGroup;
  hold: Hold | null;
  /** Remediation clock: newer image or, without one, fixed package + SLA. Null without a fix. */
  dueAt: string | null;
  /** Days past due (positive) or left (negative); null without a due date or while held. */
  overdueDays: number | null;
  /** Exposure clock: days since first seen. */
  ageDays: number;
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

export async function openFindings(pool: Pool, holds: Hold[] = [], now = new Date()): Promise<OpenFinding[]> {
  const { rows } = await pool.query(`
    select f.id, f.vuln_id, f.severity, f.score, f.title, f.pkg_name, f.pkg_type,
           f.image_registry || '/' || f.image_repository as image,
           f.fixed_version, f.scanners, f.primary_link, f.first_seen_at, f.fix_available_at, f.fix_in_control_at,
           coalesce(vi.kev, false) as kev, vi.kev_added_at, coalesce(vi.kev_ransomware, false) as kev_ransomware,
           vi.epss, vi.epss_percentile,
           coalesce(max(case we.exposure when 'internet' then 2 when 'lan' then 1 end), 0) as exposure_rank,
           coalesce(array_agg(distinct s.namespace || '/' || s.workload_kind || '/' || s.workload_name)
                    filter (where s.id is not null), '{}') as workloads
    from findings f
    left join vuln_intel vi on vi.vuln_id = f.vuln_id
    left join finding_sightings s on s.finding_id = f.id and s.active
    left join workload_exposure we
      on we.active and we.namespace = s.namespace and we.workload_kind = s.workload_kind and we.workload_name = s.workload_name
    where f.status = 'open'
    group by f.id, vi.vuln_id
  `);
  const held = activeHolds(holds, now);
  return rows.map((r) => {
    const exposure = EXPOSURE_BY_RANK[Number(r.exposure_rank)] ?? "internal";
    const epss = r.epss === null ? null : Number(r.epss);
    const fix = { fixedVersion: r.fixed_version as string, fixAvailableAt: iso(r.fix_available_at), fixInControlAt: iso(r.fix_in_control_at) };
    return {
      id: Number(r.id),
      vulnId: r.vuln_id,
      severity: r.severity,
      score: r.score === null ? null : Number(r.score),
      title: r.title,
      pkgName: r.pkg_name,
      pkgType: r.pkg_type,
      image: r.image,
      primaryLink: r.primary_link,
      ...fix,
      scanners: r.scanners,
      firstSeenAt: iso(r.first_seen_at)!,
      kev: r.kev,
      kevAddedAt: iso(r.kev_added_at),
      kevRansomware: r.kev_ransomware,
      epss,
      epssPercentile: r.epss_percentile === null ? null : Number(r.epss_percentile),
      exposure,
      workloads: (r.workloads as string[]).sort(),
      priority: priorityOf({ severity: r.severity, kev: r.kev, epss, exposure }),
      slaDays: slaDays(r.severity, r.kev),
      ...actionFor({ image: r.image, severity: r.severity, kev: r.kev, ...fix }, held, now),
      ageDays: Math.floor((now.getTime() - new Date(r.first_seen_at).getTime()) / DAY),
    };
  });
}

/** namespace/Kind/name -> how far it can be reached. Unlisted = inside the cluster only. */
export async function exposureByWorkload(pool: Pool): Promise<Map<string, string>> {
  const { rows } = await pool.query("select namespace, workload_kind, workload_name, exposure from workload_exposure where active");
  return new Map(rows.map((r) => [`${r.namespace}/${r.workload_kind}/${r.workload_name}`, r.exposure as string]));
}

/** Workloads the internet can reach (through Cloudflare), with their addresses. */
export async function exposedToInternet(pool: Pick<Pool, "query">): Promise<{ workload: string; hosts: string[] }[]> {
  const { rows } = await pool.query("select namespace, workload_kind, workload_name, hosts from workload_exposure where active and exposure = 'internet'");
  return rows.map((r) => ({ workload: `${r.namespace}/${r.workload_kind}/${r.workload_name}`, hosts: r.hosts as string[] }));
}

export interface TrendPoint {
  day: string;
  open: Record<string, number>;
  created: number;
  resolved: number;
}

/** Open findings by severity at the end of each day, plus new and resolved per day. */
export async function trend(pool: Pool, days: number): Promise<TrendPoint[]> {
  const { rows } = await pool.query(
    `
    with d as (
      select generate_series(date_trunc('day', now()) - ($1::int - 1) * interval '1 day', date_trunc('day', now()), interval '1 day') as day
    )
    select d.day,
           f.severity,
           count(*) filter (where f.first_seen_at < d.day + interval '1 day' and (f.resolved_at is null or f.resolved_at >= d.day + interval '1 day')) as open,
           count(*) filter (where f.first_seen_at >= d.day and f.first_seen_at < d.day + interval '1 day') as created,
           count(*) filter (where f.resolved_at >= d.day and f.resolved_at < d.day + interval '1 day') as resolved
    from d cross join findings f
    group by d.day, f.severity
    order by d.day
  `,
    [days],
  );
  const byDay = new Map<string, TrendPoint>();
  for (const r of rows) {
    const day = new Date(r.day).toISOString().slice(0, 10);
    let p = byDay.get(day);
    if (!p) byDay.set(day, (p = { day, open: {}, created: 0, resolved: 0 }));
    p.open[r.severity] = Number(r.open);
    p.created += Number(r.created);
    p.resolved += Number(r.resolved);
  }
  return [...byDay.values()];
}

/**
 * When the collector's first good run happened: history before it was
 * backfilled from Prometheus, which never had unfixed Medium/Low/Unknown
 * findings (dropped at scrape time), so earlier days undercount those.
 */
export async function liveSince(pool: Pool): Promise<string | null> {
  const { rows } = await pool.query(`select min(started_at) as at from collector_runs where ok and kind = 'collect'`);
  return iso(rows[0]?.at ?? null);
}

export async function findingDetail(pool: Pool, id: number) {
  const [f, sightings, events, exposure] = await Promise.all([
    pool.query(
      `select f.*, vi.kev, vi.kev_added_at, vi.kev_due_at, vi.kev_ransomware, vi.kev_name, vi.epss, vi.epss_percentile, vi.epss_date
       from findings f left join vuln_intel vi on vi.vuln_id = f.vuln_id where f.id = $1`,
      [id],
    ),
    pool.query(
      `select namespace, workload_kind, workload_name, container, image_tag, image_digest, installed_version,
              first_seen_at, last_seen_at, active
       from finding_sightings where finding_id = $1 order by active desc, last_seen_at desc limit 200`,
      [id],
    ),
    pool.query(`select type, at, details from finding_events where finding_id = $1 order by at, id limit 200`, [id]),
    pool.query(
      `select we.namespace, we.workload_kind, we.workload_name, we.exposure, we.hosts, we.via
       from workload_exposure we
       join finding_sightings s on s.active and s.finding_id = $1
         and s.namespace = we.namespace and s.workload_kind = we.workload_kind and s.workload_name = we.workload_name
       where we.active`,
      [id],
    ),
  ]);
  if (f.rows.length === 0) return null;
  return { finding: f.rows[0], sightings: sightings.rows, events: events.rows, exposure: exposure.rows };
}

/** Small policy-violation summary for the Security tab's compliance card. */
export async function policySummary(pool: Pool) {
  const { rows } = await pool.query(`
    select category, count(*) filter (where status = 'open') as open,
           count(*) filter (where status = 'resolved' and resolved_at > now() - interval '7 days') as resolved_7d
    from policy_violations group by category order by 2 desc
  `);
  return rows.map((r) => ({ category: r.category || "Other", open: Number(r.open), resolved7d: Number(r.resolved_7d) }));
}

export async function freshness(pool: Pool) {
  const { rows } = await pool.query(`
    select (select max(finished_at) from collector_runs where ok) as collector,
           (select max(updated_at) from vuln_intel) as intel,
           (select max(last_seen_at) from workload_exposure where active) as exposure,
           (select stats->'oldestScan' from collector_runs where ok and kind = 'collect' order by id desc limit 1) as oldest_scan,
           -- The last answer, even if a later run got none: the date stays true.
           (select stats->'trivyDb' from collector_runs
             where kind = 'collect' and stats->'trivyDb'->>'updatedAt' is not null order by id desc limit 1) as trivy_db,
           (select jsonb_build_object('at', fetched_at, 'built', data->'databaseBuilt', 'running', data->'running', 'failed', data->'failed')
             from source_snapshots where name = 'grype') as grype,
           (select stats->'grype' from collector_runs where ok and kind = 'collect' order by id desc limit 1) as grype_stats
  `);
  const scan = rows[0].oldest_scan as { at: string; image: string } | null;
  const db = rows[0].trivy_db as { updatedAt: string; downloadedAt: string | null } | null;
  const g = rows[0].grype as { at: string; built: string; running: number; failed: number } | null;
  const merged = rows[0].grype_stats as { withoutFix: number; imagesNotChecked: number } | null;
  return {
    /** The second scanner. Null until its first result. */
    grype: g ? { at: iso(g.at)!, database: g.built, images: g.running, failed: g.failed, withoutFix: merged?.withoutFix ?? null, notChecked: merged?.imagesNotChecked ?? null } : null,
    oldestScan: scan?.at ?? null,
    oldestScanImage: scan?.image ?? null,
    database: db?.updatedAt ?? null,
    databaseFetched: db?.downloadedAt ?? null,
    collector: iso(rows[0].collector),
    intel: iso(rows[0].intel),
    exposure: iso(rows[0].exposure),
  };
}

// ---------------------------------------------------------------------------
// The worst open vulnerabilities, for Homepage's "worst in the lab" card.
// Homepage's customapi widget (display: dynamic-list) shows `name` on the
// left, `label` on the right, and links each row to `url`.

export interface TopFinding {
  vulnId: string;
  priority: Priority;
  severity: string;
  kev: boolean;
  epss: number | null;
  exposure: Exposure;
  image: string;
  packages: string[];
  /** Workload names (namespace/name) it runs in. */
  workloads: string[];
  fixedVersion: string;
  /** Disclosure page: NVD for CVEs, GitHub for GHSAs, else Trivy's link. */
  url: string;
  /** Homepage list row: left side, e.g. "P1 CVE-2026-1234 · hermes". */
  name: string;
  /** Homepage list row: right side, e.g. "KEV · EPSS 90% · no fix". */
  label: string;
}

const PRIORITY_RANK: Record<Priority, number> = { P1: 0, P2: 1, P3: 2, P4: 3 };
const SEVERITY_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, UNKNOWN: 4 };
const EXPOSURE_RANK: Record<Exposure, number> = { internet: 0, lan: 1, internal: 2 };

/** Most urgent first: priority, then KEV, exposure, EPSS, severity, CVSS. */
export function compareRisk(a: OpenFinding, b: OpenFinding): number {
  return (
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    Number(b.kev) - Number(a.kev) ||
    EXPOSURE_RANK[a.exposure] - EXPOSURE_RANK[b.exposure] ||
    (b.epss ?? 0) - (a.epss ?? 0) ||
    (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) ||
    (b.score ?? 0) - (a.score ?? 0) ||
    a.vulnId.localeCompare(b.vulnId)
  );
}

export function disclosureUrl(vulnId: string, primaryLink: string | null): string {
  if (/^CVE-\d{4}-\d+$/.test(vulnId)) return `https://nvd.nist.gov/vuln/detail/${vulnId}`;
  if (/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/.test(vulnId)) return `https://github.com/advisories/${vulnId}`;
  return primaryLink ?? "";
}

const shortName = (w: string) => {
  const [ns, , name] = w.split("/");
  return name ?? ns ?? w;
};

/**
 * The `limit` most urgent vulnerabilities. One row per vulnerability + image:
 * the same CVE in several packages of one image (openssl and libssl3, say)
 * is one thing to fix, so it's one row.
 */
export function topFindings(rows: OpenFinding[], limit: number): TopFinding[] {
  const groups = new Map<string, OpenFinding[]>();
  for (const f of rows) {
    const k = `${f.vulnId}|${f.image}`;
    const g = groups.get(k);
    if (g) g.push(f);
    else groups.set(k, [f]);
  }
  const worst = [...groups.values()].map((g) => [...g].sort(compareRisk));
  worst.sort((a, b) => compareRisk(a[0]!, b[0]!));
  return worst.slice(0, limit).map((g) => {
    const f = g[0]!;
    const workloads = [...new Set(g.flatMap((x) => x.workloads))].sort();
    const names = [...new Set(workloads.map(shortName))];
    const where = names.length === 0 ? f.image.split("/").pop()! : names.length === 1 ? names[0]! : `${names[0]} +${names.length - 1}`;
    const fixed = g.find((x) => x.fixedVersion !== "")?.fixedVersion ?? "";
    const label = [
      f.kev ? "KEV" : null,
      f.epss !== null && f.epss >= 0.001 ? `EPSS ${Math.round(f.epss * 100)}%` : null,
      f.exposure === "internet" ? "internet" : f.exposure === "lan" ? "LAN" : null,
      fixed ? `fix ${fixed}` : "no fix",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      vulnId: f.vulnId,
      priority: f.priority,
      severity: f.severity,
      kev: f.kev,
      epss: f.epss,
      exposure: f.exposure,
      image: f.image,
      packages: [...new Set(g.map((x) => x.pkgName))].sort(),
      workloads: workloads.map((w) => {
        const [ns, , name] = w.split("/");
        return `${ns}/${name}`;
      }),
      fixedVersion: fixed,
      url: disclosureUrl(f.vulnId, f.primaryLink),
      name: `${f.priority} ${f.vulnId} · ${where}`,
      label,
    };
  });
}
