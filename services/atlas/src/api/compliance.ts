// The Compliance page: how many of our rules' checks pass, what to fix, which
// rules block, and how strong the encryption keys are. Counts come from
// Prometheus, the failing workloads and the rule list from the database.
import type { Pool } from "pg";
import type { Point } from "../collector/history.ts";
import { RULES, type SavedRules } from "../collector/rules.ts";
import { appFor, by, iconOf, list, missingNotice, num, only, plural, type Notice, type Rows, type SavedHistory } from "./lab.ts";
import type { AppEntry, StartPage } from "./start-page.ts";

export const COMPLIANCE_QUERIES = {
  // Two collectors overlap for a moment during an update: max, not sum.
  results: "max by (policy, category, result) (atlas_policy_workloads)",
  checked: "max(atlas_policy_last_success_timestamp_seconds)",
  fixed: 'max(atlas_policy_violations_resolved_7d{resolution="fixed"})',
  secrets: 'max by (namespace, resource_kind, resource_name, image_repository, image_tag, severity) (trivy_image_exposedsecrets{severity=~"Critical|High|Medium|Low"}) > 0',
  keys: "min by (secret_namespace, secret) (cert_inventory_key_compliant)",
  keyInfo: "group by (secret_namespace, secret, algorithm, bits) (cert_inventory_key_info)",
  servers: "min by (target) (cert_inventory_endpoint_key_compliant)",
  quantum: "min by (target) (cert_inventory_endpoint_pq_kex)",
} as const;
export type ComplianceRows = Rows<typeof COMPLIANCE_QUERIES>;

export interface Violation {
  policy: string;
  namespace: string;
  kind: string;
  name: string;
  message: string;
  since: string;
}
export interface Rule {
  id: string;
  /** "MS-15", for our own rules. */
  code: string | null;
  name: string;
  area: string;
  about: string;
  /** Null: the rule list was not read. */
  blocks: boolean | null;
  pass: number;
  fail: number;
  error: number;
  failing: { name: string; text: string; since: string }[];
}
export interface ImageSecret {
  id: string;
  app: string;
  icon: string | null;
  image: string;
  severity: string;
  count: number;
  /** internet | lan | cluster; null when not known. */
  reach: string | null;
}
export interface Compliance {
  at: string;
  headline: string;
  summary: string;
  notices: Notice[];
  /** Share of checks that pass, rounded down. */
  score: number | null;
  history: Point[];
  fixed: number | null;
  areas: { name: string; pass: number; fail: number }[];
  rules: Rule[];
  exceptions: { name: string; reason: string; expires: string | null; late: boolean; rules: string[] }[] | null;
  secrets: ImageSecret[];
  certificates: { total: number; weak: { name: string; text: string; key: string }[]; servers: string[] } | null;
  quantum: { ready: string[]; waiting: string[] } | null;
}

const AREA: Record<string, string> = { "Pod Security Standards (Baseline)": "Container safety, basic", "Pod Security Standards (Restricted)": "Container safety, strict", "Manifest standards": "Our own standards" };
const TARGET: Record<string, string> = { gateway: "The web gateway", "kubernetes-api": "Kubernetes", "talos-api": "Talos" };
const SEVERITY = ["Critical", "High", "Medium", "Low"];
const STALE = 3_600_000;
const fmt = (n: number) => n.toLocaleString("en-AU");

/** "sonarr-6df885dbfd" -> "sonarr": what a ReplicaSet belongs to. */
const ownerName = (kind: string | undefined, name: string) => (kind === "ReplicaSet" ? name.replace(/-[a-z0-9]{6,10}$/, "") : name);

export interface ComplianceInputs {
  rows: ComplianceRows;
  history: SavedHistory | null;
  saved: SavedRules | null | undefined;
  violations: Violation[] | undefined;
  exposure: Map<string, string> | undefined;
  apps: AppEntry[];
  words: StartPage["rules"];
}

export function buildCompliance(inp: ComplianceInputs, now = new Date()): Compliance {
  const { rows } = inp;
  const counts = new Map<string, { category: string; pass: number; fail: number; error: number }>();
  for (const s of rows.results ?? []) {
    const id = s.metric.policy ?? "";
    const c = counts.get(id) ?? { category: s.metric.category ?? "", pass: 0, fail: 0, error: 0 };
    const r = s.metric.result;
    if (r === "pass" || r === "fail" || r === "error") c[r] = num(s);
    counts.set(id, c);
  }
  const known = new Map((inp.saved?.rules ?? []).map((r) => [r.id, r]));
  const rules = [...new Set([...known.keys(), ...counts.keys()])]
    .map((id): Rule => {
      const r = known.get(id);
      const c = counts.get(id);
      const code = /^ms-\d+/.exec(id)?.[0].toUpperCase() ?? null;
      const category = r?.area || c?.category || "";
      const title = r?.title ?? id;
      return {
        id,
        code,
        name: code ? title.replace(new RegExp(`^${code}\\s+`), "") : title,
        area: AREA[category] ?? (category || "Other"),
        about: inp.words[id]?.text ?? (r?.about ?? "").replace(/\s*See docs\/\S+$/, ""),
        blocks: r ? r.blocks : null,
        pass: c?.pass ?? 0,
        fail: c?.fail ?? 0,
        error: c?.error ?? 0,
        failing: (inp.violations ?? []).filter((v) => v.policy === id).map((v) => ({ name: v.name, text: [v.namespace, v.kind].filter(Boolean).join(", "), since: v.since })),
      };
    })
    .sort((a, b) => b.fail - a.fail || (a.code ?? "~").localeCompare(b.code ?? "~", "en", { numeric: true }) || a.name.localeCompare(b.name));

  const pass = rules.reduce((n, r) => n + r.pass, 0);
  const fail = rules.reduce((n, r) => n + r.fail, 0);
  // Rounded down, so it only says 100 when nothing fails.
  const score = pass + fail ? Math.floor((1000 * pass) / (pass + fail)) / 10 : null;

  const areas = new Map<string, { name: string; pass: number; fail: number }>();
  for (const r of rules) {
    const a = areas.get(r.area) ?? { name: r.area, pass: 0, fail: 0 };
    a.pass += r.pass;
    a.fail += r.fail;
    areas.set(r.area, a);
  }

  const secrets = new Map<string, ImageSecret>();
  for (const s of rows.secrets ?? []) {
    const m = s.metric;
    const image = `${m.image_repository}:${m.image_tag}`;
    const workload = ownerName(m.resource_kind, m.resource_name ?? "");
    const app = appFor(inp.apps, workload);
    const old = secrets.get(image);
    const worse = old && SEVERITY.indexOf(old.severity) <= SEVERITY.indexOf(m.severity ?? "");
    const kind = m.resource_kind === "ReplicaSet" ? "Deployment" : m.resource_kind;
    secrets.set(image, {
      id: image,
      app: app?.name ?? workload,
      icon: iconOf(app),
      image,
      severity: worse ? old.severity : (m.severity ?? ""),
      // Containers sharing the image report the same one.
      count: Math.max(old?.count ?? 0, num(s)),
      reach: inp.exposure ? (inp.exposure.get(`${m.namespace}/${kind}/${workload}`) ?? "cluster") : null,
    });
  }

  const keyText = new Map((rows.keyInfo ?? []).map((s) => [`${s.metric.secret_namespace}/${s.metric.secret}`, s.metric.algorithm?.startsWith("RSA") ? `RSA ${s.metric.bits}` : (s.metric.algorithm ?? "")]));
  const weak = (rows.keys ?? [])
    .filter((s) => num(s) === 0)
    .map((s) => {
      const ns = s.metric.secret_namespace ?? "";
      const parked = inp.apps.find((a) => a.parked && a.workload?.split("/")[0] === ns);
      return { name: s.metric.secret ?? "", text: parked ? `${parked.name}, which is parked` : ns, key: keyText.get(`${ns}/${s.metric.secret}`) ?? "" };
    })
    .sort((a, b) => a.text.localeCompare(b.text) || a.name.localeCompare(b.name));
  const where = (rs: ComplianceRows["servers"], v: number) => [...by(rs, "target")].filter(([, x]) => x === v).map(([t]) => TARGET[t] ?? t).sort();
  const certificates = rows.keys?.length ? { total: rows.keys.length, weak, servers: where(rows.servers, 0) } : null;
  const quantum = rows.quantum?.length ? { ready: where(rows.quantum, 1), waiting: where(rows.quantum, 0) } : null;

  const today = now.toISOString().slice(0, 10);
  const exceptions = inp.saved ? inp.saved.exceptions.map((e) => ({ ...e, late: !e.expires || e.expires < today })).sort((a, b) => (a.expires ?? "").localeCompare(b.expires ?? "")) : null;

  const notices: Notice[] = missingNotice(COMPLIANCE_QUERIES, rows);
  const checked = only(rows.checked);
  if (rows.results && !rows.results.length) notices.push({ tone: "bad", kind: "missing", title: "No results from the rules", text: "Atlas has nothing to show until its next run.", open: null });
  else if (rows.checked && (checked === null || now.getTime() - checked * 1000 > STALE)) notices.push({ tone: "warn", kind: "missing", title: "These results are old", text: "Atlas has not read the rules' results for over an hour.", open: null });
  if (inp.saved === undefined || inp.violations === undefined) notices.push({ tone: "warn", kind: "missing", title: "Some details are missing", text: "Atlas could not read its own database for all of this page.", open: null });
  for (const s of secrets.values())
    notices.push({ tone: s.severity === "Critical" || s.severity === "High" ? "bad" : "warn", kind: "secret", title: `${s.count > 1 ? `${s.count} secrets` : "Secret"} found inside the ${s.app} image`, text: `${s.severity}, seen by the scanner. It may be a harmless key that ships with the app.`, open: `secret-${s.id}` });
  for (const r of rules.filter((x) => x.fail)) {
    const w = inp.words[r.id];
    notices.push({ tone: w?.waiting ? "off" : "warn", kind: w?.waiting ? "waiting" : "rule", title: w ? w.title.replace("{n}", fmt(r.fail)) : `${r.name}: ${fmt(r.fail)} to fix`, text: r.about, open: `rule-${r.id}` });
  }
  const broken = rules.filter((r) => r.error);
  if (broken.length) notices.push({ tone: "warn", kind: "rule", title: `${plural(broken.length, "rule")} could not check everything`, text: list(broken.map((r) => r.name)), open: broken.length === 1 ? `rule-${broken[0]!.id}` : null });
  const late = exceptions?.filter((e) => e.late).length ?? 0;
  if (late) notices.push({ tone: "warn", kind: "rule", title: `${plural(late, "exception")} past the end date`, text: "Renew with a fresh reason, or remove.", open: "exceptions" });
  if (weak.length) notices.push({ tone: "off", kind: "key", title: `${plural(weak.length, "certificate")} ${weak.length === 1 ? "uses" : "use"} older keys`, text: "Smaller than our standard. Tap to see which.", open: "keys" });

  return {
    at: now.toISOString(),
    headline: score === null ? "The results could not be read" : `${score.toFixed(1)}% of checks pass`,
    summary: score === null ? "" : `${fmt(pass)} pass, ${fail ? `${fmt(fail)} ${fail === 1 ? "does" : "do"} not` : "none fail"}.`,
    notices,
    score,
    history: inp.history?.data.compliance?.[""] ?? [],
    fixed: only(rows.fixed),
    areas: [...areas.values()].sort((a, b) => b.fail - a.fail || a.name.localeCompare(b.name)),
    rules,
    exceptions,
    secrets: [...secrets.values()],
    certificates,
    quantum,
  };
}

/** Null until the collector has written it. */
export async function savedRules(pool: Pick<Pool, "query">): Promise<SavedRules | null> {
  const { rows } = await pool.query(`select data from source_snapshots where name = '${RULES}'`);
  return (rows[0]?.data as SavedRules | undefined) ?? null;
}

export async function openViolations(pool: Pick<Pool, "query">): Promise<Violation[]> {
  const { rows } = await pool.query("select policy, namespace, resource_kind, resource_name, message, first_seen_at from policy_violations where status = 'open' order by policy, namespace, resource_name");
  return rows.map((r) => ({ policy: r.policy, namespace: r.namespace, kind: r.resource_kind, name: r.resource_name, message: r.message, since: new Date(r.first_seen_at).toISOString() }));
}
