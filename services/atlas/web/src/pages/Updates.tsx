// Updates: what can go in, what needs work, what waits; the versions we run;
// and what has to be renewed. Read-only: merging happens on GitHub.
import { useQuery } from "@tanstack/react-query";
import { Ban, Boxes, ChevronRight, CircleAlert, CircleCheck, ExternalLink, GitMerge, GitPullRequest, Hammer, Hand, History, Hourglass, KeyRound, LoaderCircle, RefreshCw, Server, ShieldExclamationPoint, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Row, Section, TONE, type Icon } from "../components/Rows";
import { Sheet, SheetHeader } from "../components/Sheet";
import { api, type Update, type UpdateFact, type UpdateGroup, type Updates } from "../lib/api";
import { timeOf } from "../lib/home";
import { Card, cn } from "../lib/ui";
import { dayOf, days, isOld, updatesHeadline, updatesSummary, weekdayTime } from "../lib/updates";

const GROUPS: [UpdateGroup, string, Icon, string][] = [
  ["ready", "Ready to merge", GitMerge, "text-ok"],
  ["work", "Needs work first", Hammer, "text-p3"],
  ["checking", "Still being checked", LoaderCircle, "text-muted"],
  ["waiting", "Waiting upstream", Hourglass, "text-muted"],
];
const FACT_ICON: Record<UpdateFact["kind"], Icon> = { check: CircleCheck, restart: RefreshCw, rebuild: Hammer, flaws: ShieldExclamationPoint, wait: Hourglass, hand: Hand, undo: Undo2, related: GitPullRequest };

type Open = { update: number } | "merged" | "skipped" | "nodes" | "renewals";

function Logo({ icon, line: Line = Boxes, className = "size-[26px]" }: { icon: string | null; line?: Icon; className?: string }) {
  if (!icon)
    return (
      <span className={cn("grid shrink-0 place-items-center text-faint", className)}>
        <Line className="size-[18px]" />
      </span>
    );
  // The MikroTik logo is dark grey: unreadable on the dark page without a plate.
  return <img src={`/icons/${icon}`} alt="" className={cn("shrink-0 object-contain", icon === "mikrotik.png" && "rounded-md bg-white p-[3px]", className)} />;
}

const change = (u: { from: string | null; to: string | null }) => (u.from && u.to ? `${u.from} to ${u.to}` : (u.to ?? "New image build"));

export function UpdatesPage() {
  const q = useQuery({ queryKey: ["updates"], queryFn: api.updates, staleTime: 30_000, refetchInterval: 60_000 });
  const [open, setOpen] = useState<Open | null>(null);
  const u = q.data;
  if (!u)
    return (
      <div className="grid h-full place-items-center p-8 text-sm text-muted">
        {q.isError ? <p>Atlas could not load the updates. It tries again by itself every minute.</p> : <p>Loading</p>}
      </div>
    );
  const close = () => setOpen(null);
  const shown = open && typeof open === "object" ? u.updates.find((x) => x.number === open.update) : undefined;
  return (
    <div className="mx-auto max-w-[1240px] px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-6 md:px-6 md:pt-5">
      <header className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">{updatesHeadline(u)}</h1>
        <p className="text-xs text-muted">
          {updatesSummary(u)}{" "}
          {q.isError ? (
            <span className="text-p3">Could not refresh. This is from {timeOf(u.at)}.</span>
          ) : u.databaseDown ? (
            <span className="text-p3">Atlas can't read its database.</span>
          ) : !u.github ? (
            "The first look at GitHub happens within 10 minutes."
          ) : isOld(u) ? (
            <span className="text-p3">GitHub was last read {weekdayTime(u.github)}, so this may be old.</span>
          ) : (
            `GitHub checked ${timeOf(u.github)}`
          )}
        </p>
      </header>
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start lg:gap-7">
        <div>
          {GROUPS.map(([group, label, I, colour]) => {
            const list = u.updates.filter((x) => x.group === group);
            if (!list.length) return null;
            return (
              <section key={group} className="mb-6 md:mb-7">
                <div className="mb-2.5 flex items-center gap-2.5">
                  <I className={cn("size-[18px]", colour)} />
                  <h2 className="text-sm font-semibold">{label}</h2>
                  <span className="tabular text-xs text-muted">{list.length}</span>
                </div>
                <Card className="overflow-hidden">
                  {list.map((x) => (
                    <button key={x.number} type="button" onClick={() => setOpen({ update: x.number })} className="flex w-full items-start gap-3 border-line px-3.5 py-3 text-left not-first:border-t hover:bg-panel-2">
                      <Logo icon={x.icon} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium break-words">{x.name}</span>
                        <span className="tabular block text-xs break-words text-muted">{change(x)}</span>
                        <span className="mt-0.5 block text-xs break-words">{x.why}</span>
                      </span>
                      <ChevronRight className="mt-0.5 size-[18px] shrink-0 text-faint" />
                    </button>
                  ))}
                </Card>
              </section>
            );
          })}
          {(u.skipped.length > 0 || u.merged.length > 0) && (
            <Section>
              <Card className="overflow-hidden">
                {u.skipped.length > 0 && <Row icon={Ban} tone="off" title={`${u.skipped.length} ${u.skipped.length === 1 ? "update" : "updates"} skipped`} text={`${[...new Set(u.skipped.map((s) => s.name))].join(", ")}. We closed ${u.skipped.length === 1 ? "this" : "these"}, so ${u.skipped.length === 1 ? "it stays" : "they stay"} hidden.`} onClick={() => setOpen("skipped")} />}
                {u.merged[0] && <Row icon={History} tone="ok" title={`${u.merged.length}${u.merged.length === 100 ? " or more" : ""} ${u.merged.length === 1 ? "update" : "updates"} merged in the last 7 days`} text={`Latest: ${u.merged[0].name}, ${weekdayTime(u.merged[0].at)}`} onClick={() => setOpen("merged")} />}
              </Card>
            </Section>
          )}
        </div>
        <div>
          <Section title="What we run">
            <Card className="overflow-hidden">
              {u.lines.map((l) => (
                <div key={l.key} className="flex items-center gap-3 border-line px-3.5 py-2.5 not-first:border-t">
                  <Logo icon={l.icon} line={Server} className="size-[22px]" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{l.name}</span>
                    <span className={cn("block text-xs break-words text-muted", l.tone === "warn" && "text-p3")}>{l.text}</span>
                  </span>
                  {l.version && <span className="tabular shrink-0 text-xs text-muted">{l.version}</span>}
                </div>
              ))}
              {u.nodes.length > 0 && <Row icon={Server} tone="off" title="Kernel and runtime" text={same(u) ? `The same on all ${u.nodes.length} nodes` : "Not the same on every node"} onClick={() => setOpen("nodes")} />}
            </Card>
          </Section>
          <Section title="Renewals">
            <Card className="overflow-hidden">
              {!u.renewals && <Row icon={CircleAlert} tone="unknown" title="Expiry dates are missing" text="No numbers from Prometheus" />}
              {u.renewals?.manual.slice(0, 2).map((r) => (
                <Row key={r.name} icon={KeyRound} tone={r.days < 14 ? "bad" : r.days < 60 ? "warn" : "ok"} title={r.days < 0 ? `${r.name} has expired` : `${r.name}, ${days(r.days)} left`} text={`You renew this by hand, before ${dayOf(r.on)}`} onClick={() => setOpen("renewals")} />
              ))}
              {u.renewals && (
                <Row
                  icon={RefreshCw}
                  tone={u.renewals.stuck.length ? "bad" : "ok"}
                  title={`${u.renewals.auto} renew by themselves`}
                  text={u.renewals.stuck.length ? `${u.renewals.stuck.length} should have renewed by now` : `None stuck.${u.renewals.next ? ` Next: ${u.renewals.next.name}, ${dayOf(u.renewals.next.on)}` : ""}`}
                  onClick={() => setOpen("renewals")}
                />
              )}
            </Card>
          </Section>
        </div>
      </div>
      {shown && <Details update={shown} onClose={close} />}
      {open === "merged" && (
        <ListSheet title={`${u.merged.length} ${u.merged.length === 1 ? "update" : "updates"} merged`} text="Last 7 days" onClose={close}>
          {u.merged.map((m) => <Line key={m.number} name={m.name} text={weekdayTime(m.at)} value={m.to ?? ""} href={m.url} />)}
        </ListSheet>
      )}
      {open === "skipped" && (
        <ListSheet title={`${u.skipped.length} ${u.skipped.length === 1 ? "update" : "updates"} skipped`} text="Closed by us on GitHub" onClose={close}>
          {u.skipped.map((s) => <Line key={`${s.name} ${s.to}`} name={s.name} value={s.to ?? ""} href={s.url} />)}
          <p className="mt-2 text-xs text-muted">To bring one back, tick it on the dependency dashboard on GitHub.</p>
        </ListSheet>
      )}
      {open === "nodes" && (
        <ListSheet title={`All ${u.nodes.length} nodes`} text="What each one runs" onClose={close}>
          {same(u)
            ? ([["Talos", "talos"], ["Kernel", "kernel"], ["Kubernetes", "kubernetes"], ["containerd", "containerd"]] as const).map(([label, k]) => <Line key={k} name={label} value={u.nodes[0]![k]} />)
            : u.nodes.map((n) => <Line key={n.name} name={n.name} text={`Kernel ${n.kernel}, containerd ${n.containerd}`} value={`Talos ${n.talos}, Kubernetes ${n.kubernetes}`} />)}
        </ListSheet>
      )}
      {open === "renewals" && u.renewals && (
        <ListSheet title="Renewals" text="Everything with an end date" onClose={close}>
          <h3 className="mt-1 text-xs font-medium text-muted">You renew these</h3>
          {u.renewals.manual.map((r) => <Line key={r.name} name={r.name} text={dayOf(r.on)} value={days(r.days)} />)}
          <h3 className="mt-3 text-xs font-medium text-muted">These renew themselves</h3>
          {u.renewals.stuck.map((r) => <Line key={r.name} name={r.name} text={`Should have renewed. Ends ${dayOf(r.on)}`} value={days(r.days)} bad />)}
          {u.renewals.next && <Line name={u.renewals.next.name} text={`Next certificate to renew, ${dayOf(u.renewals.next.on)}`} value={days(u.renewals.next.days)} />}
          {u.renewals.domains.map((r) => <Line key={r.name} name={r.name} text={`Domain, ${dayOf(r.on)}`} value={days(r.days)} />)}
          <Line name={`${u.renewals.auto} in total`} value={u.renewals.stuck.length ? `${u.renewals.stuck.length} stuck` : "None stuck"} />
        </ListSheet>
      )}
    </div>
  );
}

const same = (u: Updates) => new Set(u.nodes.map(({ name: _, ...v }) => JSON.stringify(v))).size === 1;

function ListSheet({ title, text, onClose, children }: { title: string; text: string; onClose: () => void; children: ReactNode }) {
  return (
    <Sheet label={title} onClose={onClose}>
      <SheetHeader title={title} text={text} onClose={onClose} />
      {children}
    </Sheet>
  );
}

function Line({ name, text, value, href, bad }: { name: string; text?: string; value: string; href?: string | null; bad?: boolean }) {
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

function Details({ update: u, onClose }: { update: Update; onClose: () => void }) {
  const facts: [string, string][] = [];
  if (u.from) facts.push(["We run", u.from]);
  if (u.to) facts.push(["Update to", u.to]);
  facts.push(["Open for", u.openDays === 0 ? "Less than a day" : days(u.openDays)]);
  return (
    <Sheet label={u.name} onClose={onClose}>
      <SheetHeader icon={u.icon ? <Logo icon={u.icon} className="size-11" /> : undefined} title={u.name} text={u.about ?? undefined} onClose={onClose} />
      <dl className="mb-3 space-y-2 text-sm">
        {facts.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4">
            <dt className="text-muted">{k}</dt>
            <dd className="tabular min-w-0 text-right break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <ul className="mb-4">
        {u.facts.map((f) => {
          const I = f.kind === "check" && f.tone !== "ok" ? CircleAlert : FACT_ICON[f.kind];
          return (
            <li key={f.text} className="flex items-start gap-2.5 py-2 text-sm">
              <I className={cn("mt-px size-[18px] shrink-0", TONE[f.tone])} />
              <span className="min-w-0 break-words">{f.text}</span>
            </li>
          );
        })}
      </ul>
      <a href={u.url} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-2 rounded-lg bg-accent py-2.5 text-sm font-medium text-white">
        <ExternalLink className="size-4" /> Open on GitHub
      </a>
    </Sheet>
  );
}
