// The start page: what needs a look, the apps, and the lab's health.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArchiveRestore, ChevronRight, CircleAlert, CircleCheck, CirclePause, Database, Ellipsis, ExternalLink, HardDrive, House, KeyRound, Network, PackageCheck, Search as SearchIcon, Server, ShieldCheck, TriangleExclamationPoint } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import { AppIcon } from "../components/AppIcon";
import { Sheet, SheetHeader } from "../components/Sheet";
import { useOpenSearch } from "../components/Shell";
import { api, type HealthLine, type Home, type HomeApp } from "../lib/api";
import { CAN_FIX } from "../lib/findings";
import { favourites, headline, logsUrl, timeOf } from "../lib/home";
import { Card, cn, fmt } from "../lib/ui";

type Icon = ComponentType<{ className?: string }>;
const TONE = { ok: "text-ok", warn: "text-p3", bad: "text-p1", unknown: "text-faint", off: "text-faint" };
const HEALTH_ICON: Record<HealthLine["key"], Icon> = { nodes: Server, volumes: HardDrive, databases: Database, backups: ArchiveRestore, network: Network };

const ROW = "flex w-full items-start gap-3 border-line px-3.5 py-3 text-left not-first:border-t";

/** One line in a card. `to` is a page in Atlas with its search, or an outside link. */
function Row({ icon: I, tone, title, text, to, onClick }: { icon: Icon; tone: keyof typeof TONE; title: string; text: string; to?: string | null; onClick?: () => void }) {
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

function Section({ title, note, children }: { title?: string; note?: string; children: ReactNode }) {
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

const phone = () => matchMedia("(max-width: 767px)").matches;

export function HomePage() {
  const home = useQuery({ queryKey: ["home"], queryFn: api.home, staleTime: 30_000, refetchInterval: 60_000 });
  const openSearch = useOpenSearch();
  const [sheet, setSheet] = useState<{ app: HomeApp } | "background" | null>(null);
  const h = home.data;
  if (!h)
    return (
      <div className="grid h-full place-items-center p-8 text-sm text-muted">
        {home.isError ? <p>Atlas could not load the start page. It tries again by itself every minute.</p> : <p>Loading</p>}
      </div>
    );
  const parked = h.apps.filter((a) => a.status === "parked");
  const favs = favourites(h.apps);
  return (
    <div className="mx-auto max-w-[1240px] px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-6 md:px-6 md:pt-5">
      <header className="mb-3 flex items-center gap-4 md:mb-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">{headline(h)}</h1>
          <p className="text-xs text-muted">
            {/* Kept data from before a failed refresh must not pass as current. */}
            {home.isError ? <span className="text-p3">Could not refresh. This is from {timeOf(h.at)}.</span> : `Checked ${timeOf(h.at)}`}
          </p>
        </div>
        <button type="button" onClick={openSearch} className="hidden w-80 items-center gap-2.5 rounded-lg border border-line bg-panel px-3 py-2 text-sm text-muted hover:text-fg md:flex">
          <SearchIcon className="size-4" />
          Search apps, flaws, nodes
          <kbd className="ml-auto font-mono text-[11px] text-faint">Ctrl K</kbd>
        </button>
      </header>
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_330px] lg:items-start lg:gap-7">
        <div>
          {(h.attention.length > 0 || parked.length > 0) && (
            <Section>
              <Card className="overflow-hidden">
                {h.attention.map((a) => (
                  <Row key={a.title + a.text} icon={a.level === "bad" ? TriangleExclamationPoint : CircleAlert} tone={a.level} title={a.title} text={a.text} to={a.link} />
                ))}
                {parked.map((a) => (
                  <Row key={a.name} icon={CirclePause} tone="off" title={`${a.name} is parked`} text={`${a.statusText} Not counted as a problem.`} onClick={() => setSheet({ app: a })} />
                ))}
              </Card>
            </Section>
          )}
          {favs.length > 0 && (
            <Section title="Favourites">
              <div className="grid grid-cols-4 gap-1 md:grid-cols-8 md:gap-2">
                {favs.map((a) => (
                  <a key={a.name} href={a.url} target="_blank" rel="noreferrer" className="flex flex-col items-center gap-2 rounded-xl px-0.5 py-2.5 text-center text-xs hover:bg-panel">
                    <AppIcon app={a} className="size-12 md:size-11" />
                    {a.name}
                  </a>
                ))}
              </div>
            </Section>
          )}
          {h.apps.length > 0 && <Apps home={h} onDetails={(app) => setSheet({ app })} />}
          {h.background.length > 0 && <Background home={h} onClick={() => setSheet("background")} />}
        </div>
        <div>
          <Section title="Lab health">
            <Card className="overflow-hidden">
              {h.health.map((x) => (
                <Row key={x.key} icon={HEALTH_ICON[x.key]} tone={x.level} title={x.title} text={x.text} />
              ))}
            </Card>
          </Section>
          {h.nodes.length > 0 && <Nodes nodes={h.nodes} />}
          <SecurityCard home={h} />
        </div>
      </div>
      {sheet === "background" && (
        <Sheet label="Background services" onClose={() => setSheet(null)}>
          <SheetHeader title={`${h.background.length} background services`} text="No web page of their own" onClose={() => setSheet(null)} />
          <ul>
            {h.background.map((b) => (
              <li key={`${b.namespace}/${b.name}`} className="flex items-center gap-3 py-2 text-sm">
                {b.ready >= b.want ? <CircleCheck className="size-[18px] shrink-0 text-ok" /> : <CircleAlert className="size-[18px] shrink-0 text-p3" />}
                <span className="min-w-0 flex-1 break-words">{b.name}</span>
                <span className="tabular shrink-0 text-xs text-faint">{b.ready >= b.want ? b.namespace : `${b.ready} of ${b.want} running`}</span>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
      {sheet && sheet !== "background" && <Details app={h.apps.find((a) => a.name === sheet.app.name) ?? sheet.app} onClose={() => setSheet(null)} />}
    </div>
  );
}

function Apps({ home, onDetails }: { home: Home; onDetails: (a: HomeApp) => void }) {
  // All of them is a long way to scroll on a phone: start with the first group.
  const [group, setGroup] = useState(() => (phone() ? home.groups[0]! : "All"));
  const shown = home.apps.filter((a) => group === "All" || a.group === group);
  return (
    <Section title="All apps" note={`${home.apps.filter((a) => a.status === "ok").length} of ${home.apps.length} running`}>
      <div className="-mx-4 mb-2.5 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:px-0">
        {["All", ...home.groups].map((g) => (
          <button key={g} type="button" aria-pressed={g === group} onClick={() => setGroup(g)} className={cn("rounded-full border border-line px-3 py-1.5 text-[13px] whitespace-nowrap text-muted", g === group && "border-fg bg-fg text-bg")}>
            {g}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-x-1 gap-y-0.5 md:grid-cols-3 md:gap-x-2.5">
        {shown.map((a) => (
          <div key={a.name} className="flex min-w-0 items-center rounded-lg hover:bg-panel">
            <a href={a.url} target="_blank" rel="noreferrer" className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-0.5 md:pl-2">
              <AppIcon app={a} />
              <span className="min-w-0 text-sm">
                <span className="block truncate">{a.name}</span>
                <span className="flex items-center gap-1 text-xs text-muted">
                  {a.homeOnly && <House aria-label="Home or VPN only" className="size-3 shrink-0 text-faint" />}
                  <span className={cn("truncate", a.status === "down" && "text-p1")}>{a.status === "down" ? "Not running" : a.status === "parked" ? "Parked" : a.about}</span>
                </span>
              </span>
            </a>
            <button type="button" aria-label={`Details for ${a.name}`} onClick={() => onDetails(a)} className="grid h-11 w-8 shrink-0 place-items-center rounded-lg text-faint hover:text-fg">
              <Ellipsis className="size-[18px]" />
            </button>
          </div>
        ))}
      </div>
      <p className="mt-2 flex items-center gap-1.5 text-xs text-faint">
        <House className="size-3" /> Opens only at home or on the VPN
      </p>
    </Section>
  );
}

function Background({ home, onClick }: { home: Home; onClick: () => void }) {
  const short = home.background.filter((b) => b.ready < b.want).length;
  return (
    <Section>
      <Card className="overflow-hidden">
        <Row icon={short ? CircleAlert : CircleCheck} tone={short ? "warn" : "ok"} title={`${home.background.length} background services`} text={short ? `${short} not fully running` : "No web page of their own. All running."} onClick={onClick} />
      </Card>
    </Section>
  );
}

function Nodes({ nodes }: { nodes: Home["nodes"] }) {
  const cell = (v: number | null, unit: string, high: number) => <td className={cn("py-2 pr-1.5 text-right last:pr-3.5", v !== null && v >= high && "text-p3")}>{v === null ? "?" : `${v}${unit}`}</td>;
  return (
    <Section title="Nodes">
      <Card>
        <table className="tabular w-full text-[13px]">
          <thead>
            <tr className="text-xs text-faint">
              <th className="py-2 pl-3.5 text-left font-normal"><span className="sr-only">Node</span></th>
              {["CPU", "Memory", "Disk", "Temp"].map((t) => <th key={t} className="py-2 pr-1.5 text-right font-normal last:pr-3.5">{t}</th>)}
            </tr>
          </thead>
          <tbody>
            {nodes.map((n) => (
              <tr key={n.name} className="border-t border-line">
                <td className={cn("py-2 pl-3.5", !n.ready && "text-p1")} title={n.controlPlane ? "Control plane" : "Worker"}>{n.name}</td>
                {cell(n.cpu, "%", 90)}
                {cell(n.memory, "%", 85)}
                {cell(n.disk, "%", 75)}
                {cell(n.temperature, "°", 85)}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </Section>
  );
}

function SecurityCard({ home }: { home: Home }) {
  const s = home.security;
  const r = home.renewal;
  if (!s && !r) return null;
  const fixes = s && [s.update && `${s.update} with a newer image`, s.rebuild && `${s.rebuild} we can rebuild`, s.waiting && `${s.waiting} waiting upstream`].filter(Boolean).join(", ");
  return (
    <Section title="Security and renewals">
      <Card className="overflow-hidden">
        {s && (
          <Row
            icon={ShieldCheck}
            tone={s.kev ? "bad" : "ok"}
            title={s.kev ? `${fmt.format(s.kev)} known to be exploited` : "Nothing known to be exploited"}
            text={`${fmt.format(s.p2)} likely or exposed (P2). ${s.overdue ? `${fmt.format(s.overdue)} past the target time.` : "None past the target time."}`}
            to="/security"
          />
        )}
        {s && <Row icon={PackageCheck} tone="off" title={`${fmt.format(s.fix)} findings have a fix`} text={fixes || "Nothing to do"} to={s.update + s.rebuild > 0 ? `/security?g=${CAN_FIX}` : "/security"} />}
        {r && <Row icon={KeyRound} tone={r.days < 30 ? "warn" : "off"} title={`Next renewal by hand in ${r.days} days`} text={r.item} />}
      </Card>
    </Section>
  );
}

function Details({ app: a, onClose }: { app: HomeApp; onClose: () => void }) {
  const facts: [string, string][] = [["Status", a.statusText]];
  if (a.version) facts.push(["Version", a.version]);
  facts.push(["Opens from", a.homeOnly ? "Home or VPN only" : "Anywhere, after sign-in"]);
  if (a.findings) facts.push(["Findings", `${fmt.format(a.findings.open)} open, ${fmt.format(a.findings.p1p2)} are P1 or P2`], ["With a fix", fmt.format(a.findings.fix)]);
  const small = "rounded-lg border border-line py-2.5 text-center text-sm hover:bg-panel-2";
  return (
    <Sheet label={a.name} onClose={onClose}>
      <SheetHeader icon={<AppIcon app={a} className="size-11" />} title={a.name} text={a.about} onClose={onClose} />
      <dl className="mb-4 space-y-2 text-sm">
        {facts.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4">
            <dt className="text-muted">{k}</dt>
            <dd className="tabular text-right">{v}</dd>
          </div>
        ))}
      </dl>
      <a href={a.url} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-2 rounded-lg bg-accent py-2.5 text-sm font-medium text-white">
        <ExternalLink className="size-4" /> Open {a.name}
      </a>
      {a.workload && (
        <div className="mt-2 grid grid-cols-3 gap-2">
          <Link to="/security" search={{ q: a.workload } as never} className={small}>Findings</Link>
          <a href={logsUrl(a.workload)} target="_blank" rel="noreferrer" className={small}>Logs</a>
          {a.argo && <a href={`https://argocd.jupitertech.net/applications/argocd/${a.argo}`} target="_blank" rel="noreferrer" className={small}>Argo CD</a>}
        </div>
      )}
    </Sheet>
  );
}
