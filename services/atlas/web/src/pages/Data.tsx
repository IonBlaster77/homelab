// Data: databases and their backups, storage, and the volumes to watch.
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { ArchiveRestore, ChevronRight, CircleCheck, Container, Database as DatabaseIcon, HardDrive, History, Layers, Lock, PackageOpen, RefreshCw } from "lucide-react";
import { COLUMNS, Facts, LabFrame, Line, ListSheet, Logo, Meter, OpenLink, useOpen } from "../components/Details";
import { Notices } from "../components/Notices";
import { Row, ROW, Section, TONE, type Icon } from "../components/Rows";
import { api, type Data, type Database } from "../lib/api";
import { when } from "../lib/lab";
import { Card, cn, fmt } from "../lib/ui";

const SHOWN = 6;
const backedUp = (d: Database) => (d.backup ? `Backed up ${when(d.backup)}` : "No backup found");

export function DataPage() {
  const q = useQuery({ queryKey: ["data"], queryFn: api.data, staleTime: 30_000, refetchInterval: 60_000 });
  const { o } = useSearch({ from: "/data" });
  const open = useOpen("/data", o);
  return (
    <LabFrame q={q} what="the databases and storage">
      {(d) => {
        const db = d.databases.find((x) => open.is(`db-${x.id}`));
        const rest = d.databases.slice(SHOWN);
        const restSick = rest.filter((x) => !x.healthy || x.late).length;
        const most = Math.max(...d.growth.map((g) => g.value), 1);
        const v = d.volumes;
        const inUse = v ? v.healthy + v.degraded + v.faulted : 0;
        return (
          <>
            <div className={COLUMNS}>
              <div>
                <Notices list={d.notices} show={open.show} />
                {d.databases.length > 0 && (
                  <Section title="Databases" note="Largest first">
                    <Card className="overflow-hidden">
                      {d.databases.slice(0, SHOWN).map((x) => (
                        <button key={x.id} type="button" onClick={open.show(`db-${x.id}`)} className={cn(ROW, "hover:bg-panel-2")}>
                          <Logo icon={x.icon} line={DatabaseIcon} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium break-words">{x.name}</span>
                            <span className={cn("block text-xs text-muted", (x.late || !x.healthy) && "text-p1")}>{x.healthy ? backedUp(x) : "Not healthy"}</span>
                          </span>
                          <span className="tabular mt-0.5 text-xs text-muted">{x.sizeText}</span>
                          <ChevronRight className="mt-0.5 size-[18px] shrink-0 text-faint" />
                        </button>
                      ))}
                      {rest.length > 0 && <Row icon={CircleCheck} tone={restSick ? "warn" : "ok"} title={`${rest.length} more, ${restSick ? `${restSick} with a problem` : "all healthy"}`} text="Show every database" onClick={open.show("databases")} />}
                    </Card>
                  </Section>
                )}
                {d.growth.length > 0 && (
                  <Section title="Grew most this week" note="One copy each, with snapshots">
                    <Card className="grid gap-3 p-3.5">
                      {d.growth.map((g) => <Meter key={g.name} label={g.name} strong value={(100 * g.value) / most} text={g.text} warn={101} bad={101} />)}
                    </Card>
                  </Section>
                )}
              </div>
              <div>
                <Section title="Backups">
                  <Card className="overflow-hidden">
                    {d.backups.map((b) => (
                      <div key={b.key} className={ROW}>
                        <ArchiveRestore className={cn("mt-0.5 size-[18px] shrink-0", TONE[b.tone])} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{b.name}</span>
                          <span className="block text-xs text-muted">{b.text}</span>
                        </span>
                        <span className="tabular shrink-0 text-right text-xs text-muted">{b.at ? <>{b.key === "databases" && <>Oldest<br /></>}{when(b.at)}</> : "No number"}</span>
                      </div>
                    ))}
                  </Card>
                </Section>
                <Section title="Storage" note="Used space per server">
                  <Card className="overflow-hidden">
                    {v && <Row icon={HardDrive} tone={v.faulted ? "bad" : v.degraded ? "warn" : "ok"} title={`${v.healthy} of ${inUse} volumes in use are healthy`} text={v.detached ? `${v.detached} more are not in use right now` : "None are idle"} />}
                    <div className={cn(ROW, "grid gap-3")}>{d.storage.length ? d.storage.map((s) => <Meter key={s.name} label={s.name} value={s.full} warn={80} bad={90} />) : <span className="text-xs text-muted">No numbers from Prometheus</span>}</div>
                  </Card>
                </Section>
                {d.full.length > 0 && (
                  <Section title="Fullest volumes">
                    <Card className="grid gap-3 p-3.5">
                      {d.full.map((f) => <Meter key={f.name} label={f.name} value={f.value} warn={85} bad={95} />)}
                    </Card>
                  </Section>
                )}
                <Section title="Other stores">
                  <Card className="overflow-hidden">
                    <Store icon={Layers} name="Redis" text="Shared cache" value={d.stores.redis && `${d.stores.redis.up} of ${d.stores.redis.of} up`} bad={!!d.stores.redis && d.stores.redis.up < d.stores.redis.of} />
                    <Store icon={Container} name="Harbor" text={d.stores.harbor?.images ? `${fmt.format(d.stores.harbor.images)} image collections` : "Images"} value={d.stores.harbor && d.stores.harbor.size} />
                    <Store icon={PackageOpen} name="RustFS" text="Holds the database backups" value={d.stores.rustfs === null ? null : `${d.stores.rustfs}% full`} />
                  </Card>
                </Section>
              </div>
            </div>
            {db && <DatabaseSheet d={db} onClose={open.close} />}
            {open.is("databases") && (
              <ListSheet title="All databases" text="Problems first, then the largest" onClose={open.close}>
                {d.databases.map((x) => <Line key={x.id} name={x.name} text={x.healthy ? backedUp(x) : "Not healthy"} value={x.sizeText ?? ""} bad={!x.healthy || x.late} />)}
              </ListSheet>
            )}
            {open.is("spread") && <SpreadSheet d={d} onClose={open.close} />}
            {open.is("restore") && (
              <ListSheet title="Restore tests" text="Not built yet" onClose={open.close}>
                <p className="mb-2 text-sm">A backup is only proven once it has been restored. Atlas should show when each database was last tested.</p>
                {([[History, "First: note a test by hand, with the date and result"], [RefreshCw, "Later: a monthly test that restores one database to a throwaway copy, checks it and deletes it"], [Lock, "Both need sign-in roles, so they come with the editing features"]] as [Icon, string][]).map(([I, t]) => (
                  <p key={t} className="flex items-start gap-2.5 py-2 text-sm">
                    <I className="mt-px size-[18px] shrink-0 text-faint" />
                    {t}
                  </p>
                ))}
              </ListSheet>
            )}
          </>
        );
      }}
    </LabFrame>
  );
}

function Store({ icon: I, name, text, value, bad }: { icon: Icon; name: string; text: string; value: string | null; bad?: boolean }) {
  return (
    <div className={ROW}>
      <I className="mt-0.5 size-[18px] shrink-0 text-faint" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{name}</span>
        <span className="block text-xs text-muted">{text}</span>
      </span>
      <span className={cn("tabular text-xs text-muted", bad && "text-p1")}>{value ?? "No number"}</span>
    </div>
  );
}

function DatabaseSheet({ d, onClose }: { d: Database; onClose: () => void }) {
  const facts: [string, string][] = [["State", d.healthy ? "Healthy" : "Not healthy"]];
  if (d.sizeText) facts.push(["Size", d.sizeText]);
  if (d.room) facts.push(["Disk space set aside", d.room]);
  facts.push(["Copies running", String(d.copies)]);
  if (d.lag !== null && d.copies > 1) facts.push(["Second copy is behind by", d.lag ? `${d.lag} s` : "Nothing"]);
  if (d.node) facts.push(["Led from", d.node]);
  facts.push(["Last full backup", d.backup ? when(d.backup) : "None found"], ["Restore tested", "Not on record"]);
  return (
    <ListSheet title={d.name} text={d.version ? `PostgreSQL ${d.version}` : "PostgreSQL"} icon={d.icon ? <Logo icon={d.icon} className="size-9" /> : <DatabaseIcon className="size-6 text-muted" />} onClose={onClose}>
      <Facts rows={facts} />
      <OpenLink to="https://pgadmin.jupitertech.net">Open pgAdmin</OpenLink>
    </ListSheet>
  );
}

function SpreadSheet({ d, onClose }: { d: Data; onClose: () => void }) {
  return (
    <ListSheet title="Where databases are led from" text="Each has a second copy on another server" onClose={onClose}>
      {d.spread.map((s) => <Line key={s.name} name={s.name} text={s.databases.join(", ") || "None"} value={String(s.databases.length)} />)}
    </ListSheet>
  );
}
