import { Bot, Bug, ChartColumn, ChartGantt, LayoutPanelLeft, Package, Paperclip, Waypoints } from "lucide-react";
import type { HomeApp, Status } from "../lib/api";
import { cn } from "../lib/ui";

/** For apps without a logo: `lucide:<name>` in the start page's settings. */
const LINE_ICONS = { bot: Bot, bug: Bug, "chart-column": ChartColumn, "chart-gantt": ChartGantt, "layout-panel-left": LayoutPanelLeft, paperclip: Paperclip, waypoints: Waypoints };

const DOT: Record<Status, { className: string; label: string }> = {
  ok: { className: "bg-ok", label: "Running" },
  down: { className: "bg-p1", label: "Not running" },
  parked: { className: "bg-faint", label: "Parked" },
  unknown: { className: "bg-panel-2 ring-1 ring-inset ring-faint", label: "Status unknown" },
};

export function AppIcon({ app, className, dot = true }: { app: HomeApp; className?: string; dot?: boolean }) {
  const line = app.icon.startsWith("lucide:") ? (LINE_ICONS[app.icon.slice(7) as keyof typeof LINE_ICONS] ?? Package) : null;
  const Line = line;
  return (
    <span className={cn("relative block size-8 shrink-0", className)}>
      {Line ? (
        <span className="grid size-full place-items-center rounded-[24%] border border-line bg-panel-2">
          <Line className="size-3/5" />
        </span>
      ) : (
        <img src={`/icons/${app.icon}`} alt="" className="size-full object-contain" />
      )}
      {dot && <span role="img" aria-label={DOT[app.status].label} title={DOT[app.status].label} className={cn("absolute -right-1 -bottom-1 size-3 rounded-full border-2 border-bg", DOT[app.status].className)} />}
    </span>
  );
}
