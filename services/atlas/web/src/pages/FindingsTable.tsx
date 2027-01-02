import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight, ChevronUp, Search, SlidersHorizontal, X } from "lucide-react";
import { useDeferredValue, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { FindingRow } from "../lib/api";
import { COMPARE, GROUPS, groupFlaws, PRIORITIES, SEVERITIES, type Flaw, type FlawImage, type SortKey } from "../lib/findings";
import { Card, cn, ExposureBadge, fmt, GROUP_INFO, GroupBadge, KevBadge, pct, PriorityBadge, SEVERITY_INFO, SeverityBadge, shortImage } from "../lib/ui";
import type { SecuritySearch } from "./Security";

const COLS = "grid-cols-[48px_minmax(170px,1.5fr)_84px_52px_78px_minmax(180px,1.7fr)_minmax(150px,1fr)_minmax(96px,0.9fr)_66px_40px]";
const FILTERS = ["p", "sev", "exp", "g", "by"] as const;
type FilterKey = (typeof FILTERS)[number];

const SORTS: [SortKey, string][] = [
  ["priority", "Risk"],
  ["severity", "Severity"],
  ["epss", "EPSS"],
  ["due", "Due date"],
  ["age", "Oldest"],
];

/** A flaw, or (when it is expanded) one of its images. */
type Line = { flaw: Flaw; img?: FlawImage };

const wide = matchMedia("(min-width: 768px)");
const useWide = () =>
  useSyncExternalStore(
    (cb) => {
      wide.addEventListener("change", cb);
      return () => wide.removeEventListener("change", cb);
    },
    () => wide.matches,
  );

const parse = (s?: string) => new Set((s ?? "").split(",").filter(Boolean));

export function FindingsTable({
  rows,
  loading,
  error,
  search,
  setSearch,
}: {
  rows: FindingRow[] | undefined;
  loading: boolean;
  error: Error | null;
  search: SecuritySearch;
  setSearch: (p: Partial<SecuritySearch>) => void;
}) {
  const isWide = useWide();
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "priority", desc: false });
  const [q, setQ] = useState(search.q ?? "");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [showFilters, setShowFilters] = useState(false);
  const dq = useDeferredValue(q.trim().toLowerCase());

  const sets = useMemo(() => ({ p: parse(search.p), sev: parse(search.sev), exp: parse(search.exp), g: parse(search.g), by: parse(search.by) }), [search.p, search.sev, search.exp, search.g, search.by]);

  // Filter the findings, then group: a flaw counts only the images that match.
  const filtered = useMemo(() => {
    const ok = (set: Set<string>, v: string) => set.size === 0 || set.has(v);
    return (rows ?? []).filter(
      (f) =>
        ok(sets.p, f.priority) &&
        ok(sets.sev, f.severity) &&
        ok(sets.exp, f.exposure) &&
        ok(sets.g, f.group) &&
        ok(sets.by, f.scanners) &&
        (!search.image || f.image === search.image) &&
        (!dq ||
          f.vulnId.toLowerCase().includes(dq) ||
          f.pkgName.toLowerCase().includes(dq) ||
          f.image.toLowerCase().includes(dq) ||
          f.workloads.some((w) => w.toLowerCase().includes(dq))),
    );
  }, [rows, sets, search.image, dq]);
  const flaws = useMemo(() => {
    const cmp = COMPARE[sort.key];
    return groupFlaws(filtered).sort(sort.desc ? (a, b) => cmp(b, a) : cmp);
  }, [filtered, sort]);
  const lines = useMemo<Line[]>(() => flaws.flatMap((flaw) => [{ flaw }, ...(open.has(flaw.vulnId) ? flaw.images.map((img) => ({ flaw, img })) : [])]), [flaws, open]);

  /** One image: straight to the details. Several: list them first. */
  const pick = ({ flaw, img }: Line) => {
    if (img) setSearch({ f: img.main.id });
    else if (flaw.images.length === 1) setSearch({ f: flaw.images[0]!.main.id });
    else {
      const n = new Set(open);
      if (!n.delete(flaw.vulnId)) n.add(flaw.vulnId);
      setOpen(n);
    }
  };

  const toggle = (key: FilterKey, v: string) => {
    const n = new Set(sets[key]);
    if (!n.delete(v)) n.add(v);
    setSearch({ [key]: n.size ? [...n].join(",") : undefined });
  };
  const nFilters = FILTERS.reduce((n, k) => n + sets[k].size, 0);
  const anyFilter = nFilters > 0 || search.image || dq;

  // Counted in flaws, like the rows.
  const counts = useMemo(() => {
    const c = new Map<string, Set<string>>();
    for (const f of rows ?? [])
      for (const k of [f.priority, f.severity, f.exposure, f.group, f.scanners]) {
        const s = c.get(k);
        if (s) s.add(f.vulnId);
        else c.set(k, new Set([f.vulnId]));
      }
    return (k: string) => c.get(k)?.size ?? 0;
  }, [rows]);

  const chip = (key: FilterKey, v: string, label: string, dot?: string) => (
    <Chip key={v} on={sets[key].has(v)} onClick={() => toggle(key, v)} n={counts(v)} dot={dot}>
      {label}
    </Chip>
  );
  const message = loading
    ? "Loading findings…"
    : error
      ? `Couldn't load findings: ${String(error)}`
      : rows && flaws.length === 0
        ? "No findings match these filters."
        : undefined;
  const list = { lines, open, selected: search.f, pick };

  return (
    <Card className="overflow-hidden">
      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <h3 className="mr-2 text-sm font-semibold">Flaws</h3>
        <div className="relative min-w-0 flex-1 md:flex-none">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          {/* 16px on a phone: iOS zooms the page in on anything smaller. */}
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onBlur={() => setSearch({ q: q.trim() || undefined })}
            aria-label="Search flaws"
            placeholder="CVE, package, image…"
            className="h-9 w-full rounded-lg border border-line bg-panel-2 pr-2 pl-8 text-base placeholder:text-faint focus:border-accent focus:outline-none md:h-8 md:w-64 md:text-sm"
          />
        </div>
        <button
          onClick={() => setShowFilters(!showFilters)}
          aria-expanded={showFilters}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs text-muted md:hidden"
        >
          <SlidersHorizontal className="size-3.5" />
          Filters{nFilters > 0 && ` (${nFilters})`}
        </button>
        <div className={cn("flex-wrap items-center gap-2 md:flex", showFilters ? "flex w-full md:w-auto" : "hidden")}>
          <ChipGroup>{GROUPS.map((g) => chip("g", g, GROUP_INFO[g].short, GROUP_INFO[g].color))}</ChipGroup>
          <ChipGroup>{PRIORITIES.map((p) => chip("p", p, p))}</ChipGroup>
          <ChipGroup>{SEVERITIES.map((s) => chip("sev", s, SEVERITY_INFO[s].short, SEVERITY_INFO[s].color))}</ChipGroup>
          <ChipGroup>
            {chip("exp", "internet", "Internet")}
            {chip("exp", "lan", "LAN")}
            {chip("exp", "internal", "Internal")}
          </ChipGroup>
          {counts("grype") + counts("both") > 0 && (
            <ChipGroup>
              {chip("by", "both", "Both scanners")}
              {chip("by", "trivy", "Trivy only")}
              {chip("by", "grype", "Grype only")}
            </ChipGroup>
          )}
          <label className="flex items-center gap-2 text-xs text-muted md:hidden">
            Sort by
            <select
              value={sort.key}
              onChange={(e) => setSort({ key: e.target.value as SortKey, desc: false })}
              className="h-9 rounded-lg border border-line bg-panel-2 px-2 text-base text-fg"
            >
              {SORTS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {search.image && (
          <span className="inline-flex max-w-full items-center gap-1 rounded-lg border border-accent/50 bg-accent/10 px-2 py-1 font-mono text-xs">
            <span className="truncate">{shortImage(search.image)}</span>
            <button onClick={() => setSearch({ image: undefined })} aria-label="Clear image filter">
              <X className="size-3.5" />
            </button>
          </span>
        )}
        <span className="tabular w-full text-xs text-muted md:ml-auto md:w-auto">
          {rows && `${count(flaws.length, "flaw")}, ${count(filtered.length, "finding")}`}
          {anyFilter ? (
            <button
              className="ml-2 text-accent hover:underline"
              onClick={() => {
                setQ("");
                setSearch({ p: undefined, sev: undefined, exp: undefined, g: undefined, by: undefined, image: undefined, q: undefined });
              }}
            >
              Reset
            </button>
          ) : null}
        </span>
      </div>

      {message && <div className={cn("p-8 text-center text-sm", error ? "text-p1" : "text-muted")}>{message}</div>}
      {!message && (isWide ? <Table {...list} sort={sort} setSort={setSort} /> : <Cards {...list} />)}
    </Card>
  );
}

interface ListProps {
  lines: Line[];
  open: ReadonlySet<string>;
  selected?: number;
  pick: (l: Line) => void;
}

const isSelected = ({ flaw, img }: Line, id?: number) => id !== undefined && (img ? img.main.id === id : flaw.images.length === 1 && flaw.images[0]!.main.id === id);
const count = (n: number, what: string) => `${fmt.format(n)} ${what}${n === 1 ? "" : "s"}`;
const more = (xs: string[], n = 1) => xs.slice(0, n).join(", ") + (xs.length > n ? ` +${xs.length - n}` : "");
const where = (f: Flaw) => (f.images.length === 1 ? shortImage(f.image) : `${f.images.length} images`);

function Fix({ versions }: { versions: string[] }) {
  return versions.length ? (
    <span className="block truncate font-mono text-xs" title={versions.join("\n")}>
      {more(versions)}
    </span>
  ) : (
    <span className="text-xs text-faint">—</span>
  );
}

function Table({ lines, open, selected, pick, sort, setSort }: ListProps & { sort: Sort; setSort: (s: Sort) => void }) {
  const parent = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: lines.length,
    getScrollElement: () => parent.current,
    estimateSize: (i) => (lines[i]!.img ? 38 : 46),
    getItemKey: (i) => `${lines[i]!.flaw.vulnId}|${lines[i]!.img?.image ?? ""}`,
    overscan: 12,
  });
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[1110px]">
        <div className={cn("grid gap-3 border-b border-line bg-panel-2 px-4 py-2 text-[11px] font-medium tracking-wide text-faint uppercase", COLS)}>
          <Th k="priority" sort={sort} setSort={setSort}>Risk</Th>
          <span>Vulnerability</span>
          <Th k="severity" sort={sort} setSort={setSort}>Severity</Th>
          <Th k="epss" sort={sort} setSort={setSort} title="Probability of exploitation in the next 30 days (FIRST EPSS)">EPSS</Th>
          <Th k="exposure" sort={sort} setSort={setSort}>Exposure</Th>
          <Th k="image" sort={sort} setSort={setSort}>Images</Th>
          <span>What to do</span>
          <span>Fixed in</span>
          <Th k="due" sort={sort} setSort={setSort} title="Target date: from when a newer image or a fixed package came out">Due</Th>
          <Th k="age" sort={sort} setSort={setSort} title="Days since first seen">Age</Th>
        </div>
        <div ref={parent} className="max-h-[560px] overflow-y-auto">
          <div style={{ height: v.getTotalSize(), position: "relative" }}>
            {v.getVirtualItems().map((vi) => {
              const line = lines[vi.index]!;
              const { flaw: f, img } = line;
              const isOpen = open.has(f.vulnId);
              return (
                <button
                  key={vi.key}
                  onClick={() => pick(line)}
                  aria-expanded={!img && f.images.length > 1 ? isOpen : undefined}
                  style={{ position: "absolute", top: 0, left: 0, width: "100%", height: vi.size, transform: `translateY(${vi.start}px)` }}
                  className={cn(
                    "grid items-center gap-3 border-b border-line/60 px-4 text-left text-sm hover:bg-panel-2",
                    COLS,
                    (img || isOpen) && "bg-panel-2/60",
                    isSelected(line, selected) && "bg-accent/10",
                  )}
                >
                  {img ? <ImageCells img={img} /> : <FlawCells f={f} isOpen={isOpen} />}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function FlawCells({ f, isOpen }: { f: Flaw; isOpen: boolean }) {
  const many = f.images.length > 1;
  return (
    <>
      <span>
        <PriorityBadge p={f.priority} />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-mono text-[13px]">{f.vulnId}</span>
          {f.kev && <KevBadge />}
        </span>
        <span className="block truncate text-xs text-muted" title={f.packages.join("\n")}>
          {more(f.packages, 2)}
        </span>
      </span>
      <span className="flex flex-col">
        <SeverityBadge s={f.severity} />
        {f.score !== null && <span className="tabular text-[11px] text-faint">CVSS {f.score.toFixed(1)}</span>}
      </span>
      <Epss v={f.epss} />
      <span>
        <ExposureBadge e={f.exposure} />
      </span>
      <span className="flex min-w-0 items-center gap-1" title={f.images.map((i) => i.image).join("\n")}>
        {many && (isOpen ? <ChevronDown className="size-3.5 shrink-0 text-muted" /> : <ChevronRight className="size-3.5 shrink-0 text-muted" />)}
        <span className="min-w-0">
          <span className={cn("block truncate text-xs", !many && "font-mono")}>{where(f)}</span>
          <span className="block truncate text-xs text-faint" title={f.workloads.join("\n")}>
            {many ? f.images.slice(0, 3).map((i) => i.image.split("/").pop()).join(", ") : workload(f.workloads)}
          </span>
        </span>
      </span>
      <span className="min-w-0 truncate">
        <GroupBadge g={f.group} of={[f.groupImages, f.images.length]} />
      </span>
      <Fix versions={f.fixedVersions} />
      <span className="text-xs">
        <Due days={f.overdueDays} />
      </span>
      <span className="tabular text-xs text-muted">{f.ageDays}d</span>
    </>
  );
}

/** One image of an expanded flaw, in the same columns. */
function ImageCells({ img }: { img: FlawImage }) {
  const m = img.main;
  return (
    <>
      <span />
      <span className="truncate pl-3 font-mono text-xs text-muted" title={img.packages.join("\n")}>
        {more(img.packages, 2)}
      </span>
      <SeverityBadge s={m.severity} />
      <span />
      <span>
        <ExposureBadge e={m.exposure} />
      </span>
      <span className="truncate pl-4 font-mono text-xs" title={img.image}>
        {shortImage(img.image)}
      </span>
      <span title={m.hold ? `${m.hold.reason} Until: ${m.hold.until}` : undefined}>
        <GroupBadge g={m.group} />
      </span>
      <span className="min-w-0">
        <Fix versions={m.fixedVersion ? [m.fixedVersion] : []} />
      </span>
      <span className="text-xs">
        <Due days={m.overdueDays} />
      </span>
      <span className="tabular text-xs text-muted">{m.ageDays}d</span>
    </>
  );
}

const PAGE = 25;

/** The same list on a phone: one card per flaw, nothing cut off. */
function Cards({ lines, open, selected, pick }: ListProps) {
  const [n, setN] = useState(PAGE);
  return (
    <>
      <ul className="divide-y divide-line">
        {lines.slice(0, n).map((line) => {
          const { flaw: f, img } = line;
          const many = f.images.length > 1;
          const isOpen = open.has(f.vulnId);
          return (
            <li key={`${f.vulnId}|${img?.image ?? ""}`}>
              <button
                onClick={() => pick(line)}
                aria-expanded={!img && many ? isOpen : undefined}
                className={cn("block w-full px-4 py-3 text-left", img && "bg-panel-2 py-2.5 pl-8", isSelected(line, selected) && "bg-accent/10")}
              >
                {img ? (
                  <>
                    <div className="font-mono text-xs break-all">{shortImage(img.image)}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <GroupBadge g={img.main.group} />
                      {img.main.fixedVersion && <span className="font-mono break-all">{img.main.fixedVersion}</span>}
                      {img.main.overdueDays !== null && <Due days={img.main.overdueDays} />}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-2">
                      <PriorityBadge p={f.priority} />
                      <span className="min-w-0 truncate font-mono text-sm">{f.vulnId}</span>
                      {f.kev && <KevBadge />}
                      <span className="ml-auto shrink-0">
                        <SeverityBadge s={f.severity} />
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-1 text-xs">
                      <span className={cn("max-w-[70%] shrink-0 truncate", !many && "font-mono")}>{where(f)}</span>
                      {many && (isOpen ? <ChevronDown className="size-3.5 text-muted" /> : <ChevronRight className="size-3.5 text-muted" />)}
                      <span className="min-w-0 truncate text-muted">· {more(f.packages)}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <GroupBadge g={f.group} of={[f.groupImages, f.images.length]} />
                      {f.fixedVersions.length > 0 && <span className="font-mono break-all">{more(f.fixedVersions)}</span>}
                      {f.overdueDays !== null && <Due days={f.overdueDays} />}
                      {f.exposure !== "internal" && <ExposureBadge e={f.exposure} />}
                      {(f.epss ?? 0) >= 0.01 && <span>EPSS {pct(f.epss)}</span>}
                    </div>
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {lines.length > n && (
        <button onClick={() => setN(n + PAGE)} className="w-full border-t border-line px-4 py-3 text-sm text-accent">
          Show more ({fmt.format(lines.length - n)} left)
        </button>
      )}
    </>
  );
}

const workload = (ws: string[]) => {
  const [ns, , name] = (ws[0] ?? "").split("/");
  return ws.length === 0 ? "not running" : `${ns}/${name}${ws.length > 1 ? ` +${ws.length - 1}` : ""}`;
};

function Epss({ v }: { v: number | null }) {
  return <span className={cn("tabular text-xs", (v ?? 0) >= 0.1 ? "font-semibold text-p2" : (v ?? 0) >= 0.01 ? "text-p3" : "text-muted")}>{pct(v)}</span>;
}

/** Days to the target date. Nothing to do yet (held, or no fix) has none. */
function Due({ days }: { days: number | null }) {
  if (days === null) return <span className="text-faint">—</span>;
  if (days > 0) return <span className="font-semibold text-p1">{days}d over</span>;
  return <span className={cn(days >= -7 ? "font-medium text-p2" : "text-muted")}>{0 - days}d left</span>;
}

type Sort = { key: SortKey; desc: boolean };

function Th({
  k,
  sort,
  setSort,
  children,
  title,
}: {
  k: SortKey;
  sort: Sort;
  setSort: (s: Sort) => void;
  children: string;
  title?: string;
}) {
  const on = sort.key === k;
  return (
    <button title={title} onClick={() => setSort({ key: k, desc: on ? !sort.desc : false })} className={cn("flex items-center gap-0.5 text-left uppercase hover:text-fg", on && "text-fg")}>
      {children}
      {on && (sort.desc ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />)}
    </button>
  );
}

function ChipGroup({ children }: { children: ReactNode }) {
  return <div className="flex max-w-full overflow-x-auto rounded-lg border border-line">{children}</div>;
}

function Chip({ on, onClick, n, dot, children }: { on: boolean; onClick: () => void; n?: number; dot?: string; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={cn(
        "inline-flex items-center gap-1.5 border-line px-2 py-2 text-xs whitespace-nowrap md:py-1 text-muted not-first:border-l hover:bg-panel-2 hover:text-fg",
        on && "bg-accent/15 text-fg",
      )}
    >
      {dot && <span className="size-1.5 rounded-full" style={{ background: dot }} />}
      {children}
      {n !== undefined && <span className="tabular hidden text-[10px] text-faint md:inline">{n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n}</span>}
    </button>
  );
}
