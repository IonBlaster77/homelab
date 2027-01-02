// Hardware: the servers, their disks, the NAS and the network gear.
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { ChevronRight, CircleAlert, CircleCheck, CircleQuestionMark, EyeOff, HardDrive, Plug, Server as ServerIcon } from "lucide-react";
import { COLUMNS, Facts, Group, LabFrame, Line, LineChart, ListSheet, Logo, Meter, OpenLink, useOpen } from "../components/Details";
import { Notices } from "../components/Notices";
import { Row, ROW, Section, TONE } from "../components/Rows";
import { api, type Disk, type Gear, type Hardware, type Server } from "../lib/api";
import { diskTitle, leftText, nasDisksText, sizeText, terabytes } from "../lib/lab";
import { ago, Card, cn } from "../lib/ui";

const C = (n: number | null) => (n === null ? "No number" : `${n}°C`);

export function HardwarePage() {
  const q = useQuery({ queryKey: ["hardware"], queryFn: api.hardware, staleTime: 30_000, refetchInterval: 60_000 });
  const { o } = useSearch({ from: "/hardware" });
  const open = useOpen("/hardware", o);
  return (
    <LabFrame q={q} what="the hardware">
      {(h) => {
        const worn = h.disks.filter((d) => d.used !== null);
        const rest = h.disks.filter((d) => d.used === null);
        const restBad = rest.filter((d) => d.errors || !d.healthy).length;
        const server = h.servers.find((s) => open.is(`server-${s.name}`));
        const disk = h.disks.find((d) => open.is(`disk-${d.id}`));
        const gear = h.gear.find((g) => open.is(`gear-${g.name}`));
        return (
          <>
            <div className={COLUMNS}>
              <div>
                <Notices list={h.notices} show={open.show} />
                {h.servers.length > 0 && (
                  <Section title="Servers" note={`${h.totals.cores} cores${h.totals.cpu === null ? "" : ` ${h.totals.cpu}% busy`}, ${h.totals.memoryGb} GB memory${h.totals.memory === null ? "" : ` ${h.totals.memory}% used`}`}>
                    <div className="grid grid-cols-2 gap-2 md:gap-2.5 xl:grid-cols-3">
                      {h.servers.map((s) => (
                        <button key={s.name} type="button" onClick={open.show(`server-${s.name}`)} className="grid gap-2.5 rounded-xl border border-line bg-panel p-3 text-left hover:bg-panel-2 md:p-3.5">
                          <span className="flex items-center gap-2 text-sm">
                            {s.ready ? <CircleCheck className="size-[18px] shrink-0 text-ok" /> : <CircleAlert className="size-[18px] shrink-0 text-p1" />}
                            <span className="min-w-0 flex-1 truncate font-semibold">{s.name}</span>
                            {s.temperature !== null && <span className="tabular text-xs text-muted">{s.temperature}°C</span>}
                          </span>
                          <Meter label="CPU" value={s.cpu} warn={85} bad={95} />
                          <Meter label="Memory" value={s.memory} warn={80} bad={90} />
                          <Meter label="Storage" value={s.storage} warn={80} bad={90} />
                        </button>
                      ))}
                    </div>
                  </Section>
                )}
                {h.disks.length > 0 && (
                  <Section title="Disk wear">
                    <Card className="overflow-hidden">
                      {worn.map((d) => (
                        <button key={d.id} type="button" onClick={open.show(`disk-${d.id}`)} className={cn(ROW, "hover:bg-panel-2")}>
                          <span className="min-w-0 flex-1">
                            <Meter label={diskTitle(d)} strong value={d.used} text={`${d.used}% used`} warn={80} bad={90} />
                            <span className="mt-1.5 block text-xs text-muted">{d.monthsLeft !== null ? leftText(d.monthsLeft) : "Time left not known yet"}</span>
                          </span>
                          <ChevronRight className="mt-0.5 size-[18px] shrink-0 text-faint" />
                        </button>
                      ))}
                      {rest.length > 0 && <Row icon={restBad ? CircleAlert : CircleCheck} tone={restBad ? "warn" : "ok"} title={`${rest.length} more disks, ${restBad ? `${restBad} with errors` : "no errors"}`} text="These do not report how worn they are" onClick={open.show("disks")} />}
                    </Card>
                  </Section>
                )}
              </div>
              <div>
                {h.nas && (
                  <Section title="NAS">
                    <Card className="overflow-hidden">
                      <a href={h.nas.url} target="_blank" rel="noreferrer" className={cn(ROW, "items-center hover:bg-panel-2")}>
                        <Logo icon={h.nas.icon} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{h.nas.about}</span>
                          <span className={cn("block text-xs text-muted", h.nas.up === false && "text-p1")}>{h.nas.up === null ? "No numbers from Prometheus" : h.nas.up ? "Answering" : "Not answering"}</span>
                        </span>
                        <ChevronRight className="size-[18px] shrink-0 text-faint" />
                      </a>
                      <div className={ROW}>{h.nas.used !== null && h.nas.total ? <Meter label="Everything" value={Math.round((100 * h.nas.used) / h.nas.total)} text={`${terabytes(h.nas.total - h.nas.used)} free of ${terabytes(h.nas.total)}`} warn={80} bad={90} /> : <span className="text-xs text-muted">Its free space is not known right now</span>}</div>
                      {h.nas.shares?.map((s) => (
                        <div key={s.name} className={ROW}>
                          {s.full === null ? (
                            <p className="flex w-full justify-between gap-3 text-xs"><span className="min-w-0 break-words text-fg">{s.name}</span><span className="tabular shrink-0 font-medium">{sizeText(s.used)}, no limit</span></p>
                          ) : (
                            <Meter strong label={s.name} value={s.full} text={`${s.full}% full, ${sizeText(s.free ?? 0)} free`} warn={80} bad={90} />
                          )}
                        </div>
                      ))}
                      <div className={cn(ROW, "text-xs text-muted")}>
                        {h.nas.shares ? <span>{h.nas.disks?.length ? `${nasDisksText(h.nas.disks)}. ` : ""}A folder's percentage is of its own limit. Read {h.nas.at ? ago(h.nas.at) : "never"}.</span> : "Its folders have not been read yet."}
                      </div>
                    </Card>
                  </Section>
                )}
                {h.gear.length > 0 && (
                  <Section title="Network gear">
                    <Card className="overflow-hidden">
                      {h.gear.map((g) => <GearRow key={g.name} g={g} onClick={g.facts.length ? open.show(`gear-${g.name}`) : undefined} />)}
                    </Card>
                  </Section>
                )}
                <Section title="Not watched yet">
                  <Card className="overflow-hidden">
                    <Row icon={EyeOff} tone="off" title="The UPS and the PC" text="Nothing reports on these yet." />
                  </Card>
                </Section>
              </div>
            </div>
            {server && <ServerSheet s={server} h={h} onClose={open.close} />}
            {disk && <DiskSheet d={disk} onClose={open.close} />}
            {gear && <GearSheet g={gear} onClose={open.close} />}
            {open.is("disks") && (
              <ListSheet title="Disks without a wear number" text="Watched for errors and heat" onClose={open.close}>
                {rest.map((d) => <Line key={d.id} name={d.model} text={`${diskTitle(d)}, ${d.errors ? `${d.errors} errors` : "no errors"}${d.years === null ? "" : `, on for ${d.years} years`}`} value={C(d.temperature)} bad={d.errors > 0 || !d.healthy} />)}
              </ListSheet>
            )}
          </>
        );
      }}
    </LabFrame>
  );
}

function GearRow({ g, onClick }: { g: Gear; onClick?: () => void }) {
  const body = (
    <>
      <Logo icon={g.icon} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{g.name}</span>
        <span className={cn("block text-xs break-words text-muted", (g.tone === "bad" || g.tone === "warn") && TONE[g.tone])}>{g.text}</span>
      </span>
      {onClick ? <ChevronRight className="mt-0.5 size-[18px] shrink-0 text-faint" /> : g.tone === "off" && <CircleQuestionMark className="mt-0.5 size-[18px] shrink-0 text-faint" />}
    </>
  );
  return onClick ? <button type="button" onClick={onClick} className={cn(ROW, "hover:bg-panel-2")}>{body}</button> : <div className={ROW}>{body}</div>;
}

function ServerSheet({ s, h, onClose }: { s: Server; h: Hardware; onClose: () => void }) {
  const facts: [string, string][] = [["Role", s.controlPlane ? "Control plane and apps" : "Apps"]];
  if (s.upDays !== null) facts.push(["Running for", s.upDays === 1 ? "1 day" : `${s.upDays} days`]);
  if (s.cores !== null) facts.push(["Cores", String(s.cores)]);
  if (s.volumes !== null) facts.push(["Storage volumes in use here", String(s.volumes)]);
  return (
    <ListSheet title={s.name} text={[s.model, s.memoryGb !== null && `${s.memoryGb} GB memory`].filter(Boolean).join(", ")} icon={<ServerIcon className="size-6 text-muted" />} onClose={onClose}>
      {!s.ready && <p className="mb-3 text-sm text-p1">Kubernetes can't use this server right now.</p>}
      <Facts rows={facts} />
      <Group title="CPU and memory, last 24 hours (%)">
        <LineChart label={`CPU and memory of ${s.name} over 24 hours`} unit="%" max={100} step={50} lines={[{ name: "CPU", points: s.lines.cpu }, { name: "Memory", points: s.lines.memory }]} />
      </Group>
      <Group title="Hottest core, last 24 hours (°C)">
        <LineChart label={`Temperature of ${s.name} over 24 hours`} unit="°C" min={20} max={100} step={40} lines={[{ name: "Hottest core", points: s.lines.temperature }]} className="h-28" />
      </Group>
      <Group title="Disks">
        {h.disks.filter((d) => d.node === s.name).map((d) => <Line key={d.id} name={d.model} text={[d.kind, d.full !== null && `${d.full}% full`, d.used !== null && `${d.used}% of rated life used`].filter(Boolean).join(", ")} value={C(d.temperature)} />)}
      </Group>
    </ListSheet>
  );
}

function DiskSheet({ d, onClose }: { d: Disk; onClose: () => void }) {
  const facts: [string, string][] = [];
  if (d.used !== null) facts.push(["Rated life used", `${d.used}%`]);
  if (d.perDay !== null) facts.push(["Written on a usual day", `${d.perDay} GB`]);
  if (d.monthsLeft !== null) facts.push(["At that pace", leftText(d.monthsLeft)]);
  facts.push(["Errors", d.errors ? String(d.errors) : "None"], ["Temperature", C(d.temperature)]);
  if (d.years !== null) facts.push(["Switched on for", `${d.years} years`]);
  if (d.full !== null) facts.push(["Full", `${d.full}%`]);
  const values = d.line.map((p) => p[1]);
  return (
    <ListSheet title={d.model} text={diskTitle(d)} icon={<HardDrive className="size-6 text-muted" />} onClose={onClose}>
      {!d.healthy && <p className="mb-3 text-sm text-p1">This disk fails its own health check.</p>}
      <Facts rows={facts} />
      {d.used !== null && (
        <>
          <Group title="Rated life used, last weeks (%)">
            <LineChart label="Rated life used" unit="%" byDay step={5} min={Math.max(0, Math.floor((Math.min(...values) - 1) / 10) * 10)} max={Math.min(100, Math.ceil((Math.max(...values) + 1) / 10) * 10)} lines={[{ name: "Used", points: d.line }]} />
          </Group>
          <p className="mt-2 text-xs text-muted">Rated life is what the maker promises, not a date it fails. Many disks run well past it. The pace is a usual day of the last week, so one busy day doesn't count.</p>
        </>
      )}
    </ListSheet>
  );
}

function GearSheet({ g, onClose }: { g: Gear; onClose: () => void }) {
  return (
    <ListSheet title={g.name} text={g.about} icon={<Logo icon={g.icon} className="size-9" />} onClose={onClose}>
      <Facts rows={g.facts} />
      {g.note && (
        <p className="flex items-start gap-2.5 py-2 text-sm">
          <Plug className="mt-px size-[18px] shrink-0 text-p3" />
          {g.note}
        </p>
      )}
      <OpenLink to={g.url} home>Open its page (at home)</OpenLink>
    </ListSheet>
  );
}
