import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Clock, Database, DatabaseZap, Flame, Globe, Radar, ScanSearch, Timer } from "lucide-react";
import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import { EChart, cssVar, useColorScheme, type EChartsOption } from "../components/EChart";
import { api, type ActionGroup, type FindingRow, type Priority, type Severity, type Summary } from "../lib/api";
import { CAN_FIX, GROUPS, hasRecipe, highestRisk, patchFirst, PRIORITIES, SEVERITIES, type ImageRow } from "../lib/findings";
import { ago, Card, CardHeader, cn, fmt, GROUP_INFO, GroupBadge, PRIORITY_INFO, shortImage } from "../lib/ui";
import { FindingDrawer } from "./FindingDrawer";
import { FindingsTable } from "./FindingsTable";

export interface SecuritySearch {
  /** Comma-separated priorities, e.g. "P1,P2". */
  p?: string;
  sev?: string;
  exp?: string;
  q?: string;
  /** Comma-separated groups, e.g. "update,rebuild". */
  g?: string;
  /** Comma-separated scanners, e.g. "grype". */
  by?: string;
  image?: string;
  /** Open finding (detail panel). */
  f?: number;
}

const route = getRouteApi("/security");

export function SecurityPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const summary = useQuery({ queryKey: ["summary"], queryFn: api.summary });
  const findings = useQuery({ queryKey: ["findings"], queryFn: api.findings });
  const s = summary.data;

  const setSearch = (patch: Partial<SecuritySearch>) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false });
  const show = (patch: Partial<SecuritySearch>) => {
    setSearch(patch);
    document.getElementById("findings")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const toggle = (key: "p" | "g", v: string) => show({ [key]: search[key] === v ? undefined : v });

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-5 md:px-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Security</h1>
          <p className="mt-0.5 text-sm text-muted">
            Every running image, ranked by real risk. The tiles count findings: one flaw in one package of one image.
          </p>
        </div>
        {s && (
          <div className="flex flex-wrap gap-2 text-xs text-muted">
            <Fresh icon={Radar} label="Results read" at={s.freshness.collector} staleHours={3} hint="When Atlas last read the results." />
            <Fresh
              icon={ScanSearch}
              label="Oldest scan"
              at={s.freshness.oldestScan}
              staleHours={30}
              hint={`The image scanned longest ago${s.freshness.oldestScanImage ? `: ${s.freshness.oldestScanImage}` : ""}.`}
            />
            <Fresh
              icon={Database}
              label="Trivy database"
              at={s.freshness.database}
              staleHours={30}
              hint={`When Trivy built its list of known flaws. Trivy can't see newer ones.${s.freshness.databaseFetched ? ` Last fetched ${ago(s.freshness.databaseFetched)}.` : ""}`}
            />
            <Fresh icon={DatabaseZap} label="Grype database" at={s.freshness.grype?.database ?? null} staleHours={48} hint={grypeHint(s.freshness.grype)} />
            <Fresh icon={Flame} label="KEV + EPSS" at={s.freshness.intel} staleHours={12} hint="When the lists of exploited and likely-exploited flaws were updated." />
            <Fresh icon={Globe} label="Exposure" at={s.freshness.exposure} staleHours={3} hint="When Atlas last checked what is reachable from outside." />
          </div>
        )}
      </header>

      {summary.isError && <ErrorBox message={String(summary.error)} />}

      {/* What can be done, in every finding's one group */}
      <section aria-label="What can be done" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {GROUPS.map((g) => (
          <GroupKpi key={g} g={g} n={s ? (s.byGroup[g] ?? 0) : undefined} active={search.g === g} onClick={() => toggle("g", g)} />
        ))}
      </section>

      {/* How urgent */}
      <section aria-label="How urgent" className="mt-3 grid grid-cols-6 gap-3 xl:grid-cols-5">
        {(["P1", "P2", "P3"] as const).map((p) => (
          <PriorityKpi key={p} p={p} n={s ? (s.byPriority[p] ?? 0) : undefined} active={search.p === p} onClick={() => toggle("p", p)} />
        ))}
        <Kpi icon={Timer} label="Due in 7 days" value={s?.dueSoon} hint="We can fix it, due soon" tone={s && s.dueSoon > 0 ? "warn" : "ok"} />
        <Kpi icon={Clock} label="Overdue" value={s?.overdue} hint="Past its target date" tone={s && s.overdue > 0 ? "bad" : "ok"} />
      </section>

      <section className="mt-3 grid gap-3 lg:grid-cols-2">
        <PatchFirst rows={findings.data} active={search.image} onPick={(image) => show({ image, g: image && CAN_FIX, p: undefined })} />
        <HighestRisk rows={findings.data} active={search.image} onPick={(image) => show({ image, g: undefined, p: undefined })} />
      </section>

      <section id="findings" className="mt-3 scroll-mt-4">
        <FindingsTable rows={findings.data} loading={findings.isPending} error={findings.error} search={search} setSearch={setSearch} />
      </section>

      <section className="mt-3 grid gap-3 xl:grid-cols-3">
        <TrendCard />
        <SeverityVsPriority rows={findings.data} />
      </section>
      <section className="mt-3 grid gap-3 lg:grid-cols-2">
        <ExposureCard s={s} />
        <ComplianceCard s={s} />
      </section>

      <FindingDrawer id={search.f} rows={findings.data} onOpen={(f) => setSearch({ f })} onClose={() => setSearch({ f: undefined })} />
    </div>
  );
}

function grypeHint(g: Summary["freshness"]["grype"]) {
  if (!g) return "The second scanner. It has not sent a result yet.";
  const left = [
    g.failed > 0 && `${g.failed} of ${g.images} images could not be checked.`,
    !!g.notChecked && `${g.notChecked} newer images wait for the next run.`,
    !!g.withoutFix && `It also lists ${fmt.format(g.withoutFix)} flaws without a fix, which are not shown here.`,
  ].filter(Boolean);
  return ["The second scanner: the age of the list of known flaws it last used.", `Last run ${ago(g.at)}.`, ...left].join(" ");
}

/** One "how old is this" chip: amber past `staleHours`, or when unknown. */
function Fresh(p: { icon: ComponentType<{ className?: string }>; label: string; at: string | null; staleHours: number; hint: string }) {
  const { icon: Icon, label, at } = p;
  const stale = !at || Date.now() - new Date(at).getTime() > p.staleHours * 3600_000;
  return (
    <span
      title={`${p.hint} ${at ? new Date(at).toLocaleString() : "Not known yet."}`}
      className={cn("inline-flex items-center gap-1.5 rounded-full border bg-panel px-2.5 py-1", stale ? "border-p2/60 text-fg" : "border-line")}
    >
      <span className={cn("size-1.5 rounded-full", stale ? "bg-p2" : "bg-ok")} />
      <Icon className="hidden size-3.5 sm:block" />
      {label} · {ago(at)}
    </span>
  );
}

function ErrorBox({ message }: { message: string }) {
  return <div className="mb-3 rounded-lg border border-p1/40 bg-p1/10 px-3 py-2 text-sm text-p1">Couldn't load data: {message}</div>;
}

function GroupKpi({ g, n, active, onClick }: { g: ActionGroup; n: number | undefined; active: boolean; onClick: () => void }) {
  const i = GROUP_INFO[g];
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      title={`${i.hint} Click to filter.`}
      className={cn("relative flex flex-col overflow-hidden rounded-xl border border-line bg-panel p-4 text-left transition hover:border-faint", active && "ring-2 ring-inset ring-accent/50")}
    >
      <span className="absolute inset-x-0 top-0 h-1" style={{ background: i.color }} />
      <div className="text-xs font-semibold">{i.label}</div>
      <div className="tabular mt-1 text-2xl font-semibold">{n === undefined ? "–" : fmt.format(n)}</div>
      <div className="mt-0.5 hidden text-xs text-muted sm:block">{i.hint}</div>
    </button>
  );
}

function PriorityKpi({ p, n, active, onClick }: { p: Priority; n: number | undefined; active: boolean; onClick: () => void }) {
  const i = PRIORITY_INFO[p];
  return (
    <button
      onClick={onClick}
      title={`${i.rule}. Click to filter.`}
      className={cn(
        "group relative col-span-2 overflow-hidden rounded-xl border border-line bg-panel p-3 text-left transition hover:border-faint sm:p-4 xl:col-span-1",
        active && "ring-2 ring-inset " + i.ring,
      )}
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: i.color }} />
      <div className="flex items-center justify-between">
        <span className={cn("text-xs font-semibold", i.text)}>{p}</span>
        <span className="hidden text-[11px] text-faint group-hover:text-muted sm:inline">{active ? "filtered" : "filter"}</span>
      </div>
      <div className="tabular mt-1 text-2xl font-semibold">{n === undefined ? "–" : fmt.format(n)}</div>
      <div className="mt-0.5 text-xs text-muted">{i.label}</div>
    </button>
  );
}

function Kpi({ icon: Icon, label, value, hint, tone }: { icon: ComponentType<{ className?: string }>; label: string; value: number | undefined; hint: string; tone: "ok" | "warn" | "bad" }) {
  return (
    <div className="col-span-3 rounded-xl border border-line bg-panel p-3 text-left sm:p-4 xl:col-span-1">
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <Icon className="size-3.5" />
        {label}
      </div>
      <div className={cn("tabular mt-1 text-2xl font-semibold", tone === "bad" && "text-p1", tone === "warn" && "text-p2", tone === "ok" && "text-ok")}>
        {value === undefined ? "–" : fmt.format(value)}
      </div>
      <div className="mt-0.5 truncate text-xs text-faint">{hint}</div>
    </div>
  );
}

function TrendCard() {
  const [days, setDays] = useState(30);
  const [hideUnknown, setHideUnknown] = useState(true);
  const trend = useQuery({ queryKey: ["trend", days], queryFn: () => api.trend(days) });
  const scheme = useColorScheme();
  const sevs = SEVERITIES.filter((s) => !(hideUnknown && s === "UNKNOWN")).reverse();

  // Skip the empty days before history starts; days before the collector went
  // live were backfilled from Prometheus and undercount Medium/Low/Unknown.
  const d = useMemo(() => {
    const pts = trend.data?.points ?? [];
    const first = pts.findIndex((p) => Object.values(p.open).some((n) => (n ?? 0) > 0));
    return first > 0 ? pts.slice(first) : pts;
  }, [trend.data]);
  const liveDay = trend.data?.liveSince?.slice(0, 10);
  const liveIdx = liveDay ? d.findIndex((p) => p.day >= liveDay) : -1;

  const option = useMemo<EChartsOption>(() => {
    const line = cssVar("--color-line");
    const faint = cssVar("--color-faint");
    const backfill =
      liveIdx > 0
        ? {
            silent: true,
            itemStyle: { color: faint, opacity: 0.08 },
            label: { show: true, position: "insideTop", color: faint, fontSize: 10, formatter: "backfilled from Prometheus\n(no unfixed Med/Low/Unknown)" },
            data: [[{ xAxis: d[0]!.day.slice(5) }, { xAxis: d[liveIdx]!.day.slice(5) }]],
          }
        : undefined;
    return {
      grid: { left: 44, right: 12, top: 30, bottom: 26 },
      legend: { top: 0, left: 0, itemWidth: 10, itemHeight: 10, icon: "circle", textStyle: { fontSize: 11 } },
      tooltip: { trigger: "axis" },
      xAxis: {
        type: "category",
        data: d.map((p) => p.day.slice(5)),
        axisLine: { lineStyle: { color: line } },
        axisTick: { show: false },
        axisLabel: { fontSize: 11 },
      },
      yAxis: { type: "value", splitLine: { lineStyle: { color: line, opacity: 0.6 } }, axisLabel: { fontSize: 11 } },
      series: sevs.map((sev, i) => ({
        name: sev.charAt(0) + sev.slice(1).toLowerCase(),
        type: "line",
        stack: "open",
        symbol: "none",
        smooth: 0.2,
        lineStyle: { width: 1.5, color: cssVar(`--color-sev-${sev.toLowerCase()}`) },
        itemStyle: { color: cssVar(`--color-sev-${sev.toLowerCase()}`) },
        areaStyle: { opacity: 0.22 },
        data: d.map((p) => p.open[sev as Severity] ?? 0),
        ...(i === 0 && backfill ? { markArea: backfill } : {}),
      })),
    };
    // scheme: re-read the CSS variables when the theme flips.
  }, [d, liveIdx, hideUnknown, scheme]); // eslint-disable-line react-hooks/exhaustive-deps

  // Change since live collection started (or the window start, if later).
  const last = d.at(-1);
  const first = d[Math.max(liveIdx, 0)];
  const total = (p?: { open: Partial<Record<Severity, number>> }) =>
    p ? sevs.reduce((n, s) => n + (p.open[s] ?? 0), 0) : 0;
  const delta = last && first ? total(last) - total(first) : 0;
  const since = first ? new Date(`${first.day}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short" }) : "";

  return (
    <Card className="xl:col-span-2">
      <CardHeader
        title="Open findings over time"
        hint={
          trend.data
            ? `${delta <= 0 ? "▼" : "▲"} ${fmt.format(Math.abs(delta))} since ${since}${hideUnknown ? " · Unknown severity hidden" : ""}`
            : "Loading…"
        }
        right={
          <div className="flex items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={!hideUnknown} onChange={(e) => setHideUnknown(!e.target.checked)} className="accent-accent" />
              Unknown
            </label>
            <Segmented value={days} options={[14, 30, 60]} onChange={setDays} render={(d) => `${d}d`} />
          </div>
        }
      />
      <EChart option={option} className="h-64 w-full px-2 pb-2" />
    </Card>
  );
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  render,
}: {
  value: T;
  options: T[];
  onChange: (v: T) => void;
  render?: (v: T) => string;
}) {
  return (
    <div className="flex rounded-lg border border-line bg-panel-2 p-0.5 text-xs">
      {options.map((o) => (
        <button
          key={String(o)}
          onClick={() => onChange(o)}
          className={cn("rounded-md px-2 py-0.5 text-muted", o === value && "bg-panel text-fg shadow-sm")}
        >
          {render ? render(o) : String(o)}
        </button>
      ))}
    </div>
  );
}

const LIST_SIZE = 6;

/** A ranked list of images: the worst few, the rest on request. */
function ImageList({
  title,
  hint,
  empty,
  items,
  active,
  onPick,
  note,
}: {
  title: string;
  hint: string;
  empty: string;
  items: ImageRow[] | undefined;
  active?: string;
  onPick: (image: string | undefined) => void;
  note: (r: ImageRow) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items?.slice(0, LIST_SIZE);
  return (
    <Card>
      <CardHeader
        title={title}
        hint={hint}
        right={
          active && (
            <button onClick={() => onPick(undefined)} className="shrink-0 text-xs text-accent hover:underline">
              Clear filter
            </button>
          )
        }
      />
      <ul className={cn("px-2 pb-2", all && "max-h-[420px] overflow-y-auto")}>
        {shown?.map((t) => (
          <li key={t.image}>
            <button
              onClick={() => onPick(active === t.image ? undefined : t.image)}
              aria-pressed={active === t.image}
              className={cn("w-full rounded-lg px-2 py-2 text-left hover:bg-panel-2", active === t.image && "bg-panel-2")}
              title={t.image}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                  {t.internet && <Globe className="size-3 shrink-0 text-p2" aria-label="Reachable from the internet" />}
                  <span className="truncate font-mono text-xs">{shortImage(t.image)}</span>
                </span>
                <span className="tabular flex shrink-0 gap-2 text-xs">
                  {PRIORITIES.filter((p) => t.by[p] > 0).map((p) => (
                    <span key={p} className={PRIORITY_INFO[p].text}>
                      {p} <b>{t.by[p]}</b>
                    </span>
                  ))}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">{note(t)}</div>
            </button>
          </li>
        ))}
        {items?.length === 0 && <li className="px-2 py-6 text-center text-sm text-muted">{empty}</li>}
        {!items && <li className="px-2 py-6 text-center text-sm text-muted">Loading…</li>}
      </ul>
      {items && items.length > LIST_SIZE && (
        <button onClick={() => setAll(!all)} className="w-full border-t border-line px-4 py-2.5 text-xs text-accent hover:bg-panel-2">
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </Card>
  );
}

type ListProps = { rows: FindingRow[] | undefined; active?: string; onPick: (image: string | undefined) => void };

/** Only what we can fix today. */
function PatchFirst({ rows, active, onPick }: ListProps) {
  const items = useMemo(() => rows && patchFirst(rows), [rows]);
  return (
    <ImageList
      title="Patch these first"
      hint="Only flaws we can fix now, worst first"
      empty="Nothing to patch right now."
      items={items}
      active={active}
      onPick={onPick}
      note={(t) => (
        <>
          <GroupBadge g={t.group} />
          {t.group === "rebuild" && hasRecipe(t.image) && <span title="We already build this image, so there is a recipe for it">recipe ready</span>}
          {t.severe > 0 && <span>{t.severe} Critical/High</span>}
          {t.daysLeft !== null && (
            <span className={cn(t.daysLeft < 0 ? "font-semibold text-p1" : t.daysLeft <= 7 && "font-medium text-p2")}>
              {t.daysLeft < 0 ? `${-t.daysLeft} days overdue` : `due in ${t.daysLeft} days`}
            </span>
          )}
        </>
      )}
    />
  );
}

/** The most dangerous images, whether or not a fix exists. */
function HighestRisk({ rows, active, onPick }: ListProps) {
  const items = useMemo(() => rows && highestRisk(rows), [rows]);
  return (
    <ImageList
      title="Highest risk"
      hint="By P1, then P2, then P3, fix or no fix"
      empty="Nothing above P4."
      items={items}
      active={active}
      onPick={onPick}
      note={(t) => (t.canFix > 0 ? <span className="text-ok">{t.canFix} can be fixed now</span> : <GroupBadge g={t.group} />)}
    />
  );
}

/** How the ranking reshuffles CVSS severity: each severity's findings split by priority. */
function SeverityVsPriority({ rows }: { rows: FindingRow[] | undefined }) {
  const scheme = useColorScheme();
  const option = useMemo<EChartsOption>(() => {
    const counts = new Map<string, number>();
    for (const f of rows ?? []) counts.set(`${f.severity}|${f.priority}`, (counts.get(`${f.severity}|${f.priority}`) ?? 0) + 1);
    const line = cssVar("--color-line");
    return {
      grid: { left: 70, right: 16, top: 26, bottom: 20 },
      legend: { top: 0, left: 0, itemWidth: 10, itemHeight: 10, icon: "circle", textStyle: { fontSize: 11 } },
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      xAxis: { type: "log", logBase: 10, min: 1, splitLine: { lineStyle: { color: line, opacity: 0.6 } }, axisLabel: { fontSize: 10 } },
      yAxis: {
        type: "category",
        inverse: true,
        data: SEVERITIES.map((s) => s.charAt(0) + s.slice(1).toLowerCase()),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: line } },
        axisLabel: { fontSize: 11 },
      },
      series: PRIORITIES.map((p) => ({
        name: p,
        type: "bar",
        barMaxWidth: 10,
        itemStyle: { color: cssVar(`--color-${p.toLowerCase()}`), borderRadius: 2 },
        data: SEVERITIES.map((s) => counts.get(`${s}|${p}`) || null),
      })),
    };
  }, [rows, scheme]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Card>
      <CardHeader title="Severity vs priority" hint="Most Critical/High findings aren't urgent; some Medium/Unknown ones are (log scale)" />
      <EChart option={option} className="h-56 w-full px-2 pb-2" />
    </Card>
  );
}

function ExposureCard({ s }: { s: Summary | undefined }) {
  const items = [
    { k: "internet", label: "Internet-reachable", color: "var(--color-p2)", hint: "Public DNS + Cloudflare tunnel (behind Access)" },
    { k: "lan", label: "LAN-reachable", color: "var(--color-accent)", hint: "Gateway route without public DNS, or LoadBalancer" },
    { k: "internal", label: "Cluster-internal", color: "var(--color-p4)", hint: "No route in from outside" },
  ] as const;
  const total = s?.total ?? 0;
  return (
    <Card>
      <CardHeader title="Where findings are reachable" hint="By the most exposed workload running the image" />
      <div className="space-y-3 px-4 pb-4">
        {items.map((i) => {
          const n = s?.byExposure[i.k] ?? 0;
          return (
            <div key={i.k} title={i.hint}>
              <div className="flex justify-between text-xs">
                <span className="text-muted">{i.label}</span>
                <span className="tabular">
                  {fmt.format(n)} <span className="text-faint">· {total ? Math.round((n / total) * 100) : 0}%</span>
                </span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-panel-2">
                <div className="h-full rounded-full" style={{ width: `${total ? (n / total) * 100 : 0}%`, background: i.color }} />
              </div>
            </div>
          );
        })}
        <p className="pt-1 text-xs text-faint">
          {s ? `${fmt.format(s.imagesWithP1P2)} images hold every P1/P2 finding.` : ""}
        </p>
      </div>
    </Card>
  );
}

function ComplianceCard({ s }: { s: Summary | undefined }) {
  const total = s?.policy.reduce((n, p) => n + p.open, 0) ?? 0;
  const fixed = s?.policy.reduce((n, p) => n + p.resolved7d, 0) ?? 0;
  return (
    <Card>
      <CardHeader title="Policy compliance (Kyverno)" hint={s ? `${fmt.format(total)} open violations · ${fmt.format(fixed)} fixed this week` : ""} />
      <ul className="space-y-2 px-4 pb-4 text-xs">
        {s?.policy.map((p) => (
          <li key={p.category} className="flex items-center justify-between gap-2">
            <span className="truncate text-muted">{p.category}</span>
            <span className="tabular shrink-0">
              {fmt.format(p.open)}
              {p.resolved7d > 0 && <span className="ml-1.5 text-ok">−{p.resolved7d}</span>}
            </span>
          </li>
        ))}
        <li className="pt-1">
          <Link to="/compliance" className="text-accent hover:underline">Open Compliance</Link>
        </li>
      </ul>
    </Card>
  );
}
