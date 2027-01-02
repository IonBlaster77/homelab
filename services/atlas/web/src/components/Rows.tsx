// The one-line rows and titled sections the start page and Updates are made of.
import { Link } from "@tanstack/react-router";
import { ChevronRight, ExternalLink } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { cn } from "../lib/ui";

export type Icon = ComponentType<{ className?: string }>;
export const TONE = { ok: "text-ok", warn: "text-p3", bad: "text-p1", unknown: "text-faint", off: "text-faint" };

export const ROW = "flex w-full items-start gap-3 border-line px-3.5 py-3 text-left not-first:border-t";

/** One line in a card. `to` is a page in Atlas with its search, or an outside link. */
export function Row({ icon: I, tone, title, text, to, onClick }: { icon: Icon; tone: keyof typeof TONE; title: string; text: string; to?: string | null; onClick?: () => void }) {
  const body = (
    <>
      <I className={cn("mt-0.5 size-[18px] shrink-0", TONE[tone])} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium break-words">{title}</span>
        <span className="block text-xs break-words text-muted">{text}</span>
      </span>
      {to?.startsWith("https://") ? <ExternalLink className="mt-1 size-4 shrink-0 text-faint" /> : (to || onClick) && <ChevronRight className="mt-0.5 size-[18px] shrink-0 text-faint" />}
    </>
  );
  const hover = cn(ROW, "hover:bg-panel-2");
  if (onClick) return <button type="button" onClick={onClick} className={hover}>{body}</button>;
  if (to?.startsWith("https://")) return <a href={to} target="_blank" rel="noreferrer" className={hover}>{body}</a>;
  if (to) {
    const u = new URL(to, location.origin);
    return <Link to={u.pathname} search={Object.fromEntries(u.searchParams) as never} className={hover}>{body}</Link>;
  }
  return <div className={ROW}>{body}</div>;
}

export function Section({ title, note, children }: { title?: string; note?: string; children: ReactNode }) {
  return (
    <section className="mb-6 md:mb-7">
      {title && (
        <div className="mb-2.5 flex items-baseline gap-2.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          {note && <span className="text-xs text-muted">{note}</span>}
        </div>
      )}
      {children}
    </section>
  );
}
