// Pieces the detail sheets and the Hardware, Network, Data, Media and Compliance pages share.
import type { UseQueryResult } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Boxes, ExternalLink, House } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import type { LabPage, Point } from "../lib/api";
import { timeOf } from "../lib/home";
import { chartTime } from "../lib/lab";
import { cn } from "../lib/ui";
import { cssVar, EChart, useColorScheme } from "./EChart";
import type { Icon } from "./Rows";
import { Sheet, SheetHeader } from "./Sheet";
import { SearchBox } from "./Shell";

export function Logo({ icon, line: Line = Boxes, className = "size-[26px]" }: { icon: string | null; line?: Icon; className?: string }) {
  if (!icon)
    return (
      <span className={cn("grid shrink-0 place-items-center text-faint", className)}>
        <Line className="size-[18px]" />
      </span>
    );
  // The MikroTik logo is dark grey: unreadable on the dark page without a plate.
  return <img src={`/icons/${icon}`} alt="" className={cn("shrink-0 object-contain", icon === "mikrotik.png" && "rounded-md bg-white p-[3px]", className)} />;
}

export function ListSheet({ title, text, icon, onClose, children }: { title: string; text?: string; icon?: ReactNode; onClose: () => void; children: ReactNode }) {
  return (
    <Sheet label={title} onClose={onClose}>
      <SheetHeader icon={icon} title={title} text={text} onClose={onClose} />
      {children}
    </Sheet>
  );
}

export function Line({ name, text, value, href, bad }: { name: string; text?: string; value: string; href?: string | null; bad?: boolean }) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block break-words">{name}</span>
        {text && <span className={cn("block text-xs text-muted", bad && "text-p1")}>{text}</span>}
      </span>
      <span className="tabular max-w-[55%] text-right break-words text-muted">{value}</span>
    </>
  );
  const row = "flex items-start gap-3 py-2 text-sm";
  return href ? <a href={href} target="_blank" rel="noreferrer" className={cn(row, "-mx-2 rounded-lg px-2 hover:bg-panel-2")}>{body}</a> : <div className={row}>{body}</div>;
}

/** Name and value pairs at the top of a sheet. */
export function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="mb-3 space-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4">
          <dt className="text-muted">{k}</dt>
          <dd className="tabular min-w-0 text-right break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-4">
      <h3 className="mb-1 text-xs font-medium text-muted">{title}</h3>
      {children}
    </div>
  );
}

/** The sheet's button to the real tool. `home`: only opens at home or on the VPN. */
export function OpenLink({ to, home, children }: { to: string; home?: boolean; children: ReactNode }) {
  const I = home ? House : ExternalLink;
  return (
    <a href={to} target="_blank" rel="noreferrer" className="mt-4 flex items-center justify-center gap-2 rounded-lg bg-accent py-2.5 text-sm font-medium text-white">
      <I className="size-4" /> {children}
    </a>
  );
}

/** A labelled bar from 0 to 100%. Null is said, never drawn as empty. */
export function Meter({ label, value, text, warn = 75, bad = 90, strong }: { label: string; value: number | null; text?: string; warn?: number; bad?: number; strong?: boolean }) {
  return (
    <div className="w-full">
      <div className="mb-1 flex justify-between gap-3 text-xs">
        <span className={cn("min-w-0 break-words text-muted", strong && "text-fg")}>{label}</span>
        <span className="tabular shrink-0 font-medium">{value === null ? "No number" : (text ?? `${value}%`)}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
        {value !== null && <div className={cn("h-full rounded-full", value >= bad ? "bg-p1" : value >= warn ? "bg-p3" : "bg-s1")} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />}
      </div>
    </div>
  );
}

/** Thin lines over time, one axis. Touch or hover for the values. */
export function LineChart({ label, unit, lines, min = 0, max, step, byDay, className = "h-36" }: { label: string; unit: string; lines: { name: string; points: Point[] }[]; min?: number; max?: number; /** Between the lines across. */ step?: number; byDay?: boolean; className?: string }) {
  const scheme = useColorScheme();
  const option = useMemo(() => {
    const colours = [cssVar("--color-s1"), cssVar("--color-s2")];
    const muted = cssVar("--color-muted");
    const times = lines.flatMap((l) => l.points.map((p) => p[0] * 1000));
    const [from, to] = [Math.min(...times), Math.max(...times)];
    return {
      animation: false,
      grid: { left: 34, right: 10, top: 8, bottom: 22 },
      // richText: the page's security policy blocks the styles of an HTML one.
      tooltip: {
        trigger: "axis",
        renderMode: "richText",
        confine: true,
        backgroundColor: cssVar("--color-panel-2"),
        borderColor: cssVar("--color-line"),
        textStyle: { color: cssVar("--color-fg"), fontSize: 12 },
        axisPointer: { lineStyle: { color: muted } },
        formatter: (ps: { value: Point; seriesName: string }[]) => [chartTime(ps[0]!.value[0], byDay), ...ps.map((p) => `${p.seriesName}: ${Number(p.value[1].toFixed(1))}${unit}`)].join("\n"),
      },
      // First, middle and last time only: that fits a phone.
      xAxis: {
        type: "value",
        min: from,
        max: to,
        interval: (to - from) / 2,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: muted, fontSize: 11, alignMinLabel: "left", alignMaxLabel: "right", formatter: (ms: number) => chartTime(ms, byDay) },
      },
      yAxis: { type: "value", min, max, interval: step, splitNumber: 3, axisLabel: { color: muted, fontSize: 11 }, splitLine: { lineStyle: { color: cssVar("--color-line") } } },
      series: lines.map((l, i) => ({
        type: "line",
        name: l.name,
        showSymbol: false,
        color: colours[i],
        lineStyle: { width: 2 },
        ...(lines.length === 1 ? { areaStyle: { opacity: 0.12 } } : {}),
        data: l.points.map(([t, v]) => [t * 1000, v]),
      })),
    };
    // scheme: the colours follow dark and light.
  }, [lines, unit, min, max, step, byDay, scheme]);
  if (!lines.some((l) => l.points.length > 1)) return <p className="py-3 text-xs text-muted">No history saved yet.</p>;
  return (
    <figure aria-label={label}>
      {lines.length > 1 && (
        <figcaption className="mb-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {lines.map((l, i) => (
            <span key={l.name} className="inline-flex items-center gap-1.5">
              <span className={cn("size-2.5 rounded-sm", i ? "bg-s2" : "bg-s1")} />
              {l.name}
            </span>
          ))}
        </figcaption>
      )}
      <EChart option={option} className={className} />
    </figure>
  );
}

/** Headline, state of the data, and the page below it. */
export function LabFrame<T extends LabPage>({ q, what, children }: { q: UseQueryResult<T>; what: string; children: (d: T) => ReactNode }) {
  const d = q.data;
  if (!d)
    return (
      <div className="grid h-full place-items-center p-8 text-sm text-muted">
        {q.isError ? <p>Atlas could not load {what}. It tries again by itself every minute.</p> : <p>Loading</p>}
      </div>
    );
  return (
    <div className="mx-auto max-w-[1240px] px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-6 md:px-6 md:pt-5">
      <header className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{d.headline}</h1>
          <p className="text-xs text-muted">
            {d.summary} {q.isError ? <span className="text-p3">Could not refresh. This is from {timeOf(d.at)}.</span> : `Checked ${timeOf(d.at)}`}
          </p>
        </div>
        <SearchBox />
      </header>
      {children(d)}
    </div>
  );
}
export const COLUMNS = "lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start lg:gap-7";

/** The open sheet lives in the address (?o=), so search can link to it and Back closes it. */
export function useOpen(to: "/hardware" | "/network" | "/data" | "/media" | "/compliance", open: string | undefined) {
  const navigate = useNavigate();
  return {
    show: (o: string) => () => void navigate({ to, search: { o } }),
    close: () => void navigate({ to, search: {}, replace: true }),
    is: (o: string) => open === o,
  };
}
