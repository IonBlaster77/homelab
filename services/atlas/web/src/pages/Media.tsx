// Media: what is downloading now, what is stuck, the library and the search sites.
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { ChevronRight, ExternalLink, Film, Search } from "lucide-react";
import { COLUMNS, LabFrame, Line, ListSheet, Logo, Meter, OpenLink, useOpen } from "../components/Details";
import { Notices } from "../components/Notices";
import { Row, ROW, Section } from "../components/Rows";
import { api, type Media } from "../lib/api";
import { siteText, terabytes } from "../lib/lab";
import { Card, cn } from "../lib/ui";

export function MediaPage() {
  // The collector reads what moves every 2 minutes.
  const q = useQuery({ queryKey: ["media"], queryFn: api.media, staleTime: 30_000, refetchInterval: 60_000 });
  const { o } = useSearch({ from: "/media" });
  const open = useOpen("/media", o);
  return (
    <LabFrame q={q} what="the media apps">
      {(d) => {
        const on = d.sites?.filter((s) => s.on) ?? [];
        const queue = d.queued.find((x) => open.is(x.key));
        return (
          <>
            <div className={COLUMNS}>
              <div>
                <Notices list={d.notices} show={open.show} />
                {d.now.length > 0 && (
                  <Section title="Right now">
                    <Card className="overflow-hidden">
                      {d.now.map((x) => <NowRow key={x.key} x={x} onClick={x.open ? open.show(x.open) : undefined} />)}
                    </Card>
                  </Section>
                )}
                {d.library.length > 0 && (
                  <Section title="Library">
                    <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                      {d.library.map((x) => (
                        <Card key={x.title} className="p-3.5">
                          <p className="text-xs text-muted">{x.title}</p>
                          <p className="tabular my-0.5 text-2xl font-semibold">{x.value}</p>
                          <p className="text-xs text-muted">{x.text}</p>
                        </Card>
                      ))}
                    </div>
                  </Section>
                )}
              </div>
              <div>
                <Section title="Space for media">
                  <Card className="p-3.5">
                    <Meter label="NAS" value={d.space && Math.round((100 * d.space.used) / d.space.total)} text={d.space ? `${terabytes(d.space.total - d.space.used)} free of ${terabytes(d.space.total)}` : undefined} warn={80} bad={90} />
                  </Card>
                </Section>
                {d.sites && (
                  <Section title="Search sites">
                    <Card className="overflow-hidden">
                      <Row icon={Search} tone={!on.length ? "bad" : d.sites.some((s) => s.often) ? "warn" : "ok"} title={`${on.length} of ${d.sites.length} switched on`} text={on.map((s) => s.name).join(", ") || "None"} onClick={open.show("sites")} />
                    </Card>
                  </Section>
                )}
                <Section title="Open">
                  <Card className="overflow-hidden">
                    {d.apps.map((a) => (
                      <a key={a.name} href={a.url} target="_blank" rel="noreferrer" className={cn(ROW, "items-center hover:bg-panel-2")}>
                        <Logo icon={a.icon} line={Film} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{a.name}</span>
                          <span className="block text-xs text-muted">{a.about}</span>
                        </span>
                        <ExternalLink className="size-4 shrink-0 text-faint" />
                      </a>
                    ))}
                  </Card>
                </Section>
              </div>
            </div>
            {queue && (
              <ListSheet title={queue.title} text={queue.key === "queue-filmQueue" ? "From Radarr" : "From Sonarr"} onClose={open.close}>
                {queue.names.map((n) => <Line key={n} name={n} value="" />)}
              </ListSheet>
            )}
            {open.is("stuck") && (
              <ListSheet title="Downloads that need a look" text="What Sonarr and Radarr say about them" onClose={open.close}>
                {d.stuck.length === 0 && <p className="text-sm text-muted">Nothing is stuck any more.</p>}
                {d.stuck.map((s, i) => <Line key={i} name={s.title} text={s.text} value={s.app} />)}
                {d.apps.filter((a) => d.stuck.some((s) => s.app === a.name)).map((a) => <OpenLink key={a.name} to={`${a.url}/activity/queue`}>Open {a.name}</OpenLink>)}
              </ListSheet>
            )}
            {open.is("sites") && d.sites && (
              <ListSheet title="Search sites" text="From Prowlarr, the last 30 days" onClose={open.close}>
                {d.sites.map((s) => <Line key={s.name} name={s.name} text={siteText(s)} bad={s.often} value={!s.on ? "Off" : s.use?.searches ? `${(s.use.ms / 1000).toFixed(1)} s` : ""} />)}
                <OpenLink to="https://prowlarr.jupitertech.net">Open Prowlarr</OpenLink>
              </ListSheet>
            )}
          </>
        );
      }}
    </LabFrame>
  );
}

function NowRow({ x, onClick }: { x: Media["now"][number]; onClick?: () => void }) {
  const body = (
    <>
      <Logo icon={x.icon} line={Film} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium break-words">{x.title}</span>
        <span className={cn("block text-xs break-words text-muted", x.tone === "bad" && "text-p1")}>{x.text}</span>
      </span>
      {x.value && <span className={cn("tabular mt-0.5 shrink-0 text-xs text-muted", x.tone === "warn" && "text-p3")}>{x.value}</span>}
      {onClick && <ChevronRight className="mt-0.5 size-[18px] shrink-0 text-faint" />}
    </>
  );
  return onClick ? <button type="button" onClick={onClick} className={cn(ROW, "hover:bg-panel-2")}>{body}</button> : <div className={ROW}>{body}</div>;
}
