// Network: the internet connection, the path through our devices, services,
// Wi-Fi, what has a public address and what the cluster blocks.
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { Ban, CirclePause, CircleAlert, CircleCheck, CircleQuestionMark, Cloud, Globe, Network as NetworkIcon, Router as RouterIcon, Wifi, WifiOff, Wrench } from "lucide-react";
import { Fragment } from "react";
import { COLUMNS, LabFrame, Line, LineChart, ListSheet, Logo, OpenLink, useOpen } from "../components/Details";
import { Notices } from "../components/Notices";
import { Row, ROW, Section, TONE } from "../components/Rows";
import { api, type AccessPoint, type Network } from "../lib/api";
import { Card, cn, fmt } from "../lib/ui";

const signalText = (db: number) => (db > -60 ? "Strong signal" : db > -70 ? "Good signal" : "Weak signal");
const mbps = (n: number | null) => (n === null ? "?" : fmt.format(n));

export function NetworkPage() {
  const q = useQuery({ queryKey: ["network"], queryFn: api.network, staleTime: 30_000, refetchInterval: 60_000 });
  const { o } = useSearch({ from: "/network" });
  const open = useOpen("/network", o);
  return (
    <LabFrame q={q} what="the network">
      {(n) => {
        const ap = n.wifi.find((a) => open.is(`wifi-${a.name}`));
        const quiet = n.networks.filter((v) => v.quiet);
        return (
          <>
            <div className={COLUMNS}>
              <div>
                <Notices list={n.notices} show={open.show} />
                <Section title="Internet" note={`Megabits per second.${n.internet.week === null ? "" : n.internet.week >= 100 ? " Connected all week" : ` Connected ${n.internet.week}% of the week`}`}>
                  <Card className="p-3.5">
                    <LineChart label="Internet traffic over 24 hours" unit=" Mbps" className="h-44" lines={[{ name: `Download${n.internet.down ? `, ${n.internet.down} in 24 h` : ""}`, points: n.internet.lines.down }, { name: `Upload${n.internet.upload ? `, ${n.internet.upload} in 24 h` : ""}`, points: n.internet.lines.up }]} />
                  </Card>
                </Section>
                <Section title="Main path">
                  <Card className="p-3.5">
                    <Path n={n} />
                    <p className="mt-3 text-xs text-muted">Megabits per second right now.{n.nas && ` The NAS is also on the core switch: ${mbps(n.nas.out)} to it, ${mbps(n.nas.back)} from it.`}</p>
                  </Card>
                </Section>
                {n.networks.length > 0 && (
                  <Section title="Networks">
                    <Card className="overflow-hidden">
                      {n.networks.filter((v) => !v.quiet).map((v) => (
                        <div key={v.id} className={ROW}>
                          <NetworkIcon className="mt-0.5 size-[18px] shrink-0 text-faint" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium">{v.name}</span>
                            <span className="block text-xs text-muted">VLAN {v.id}</span>
                          </span>
                          <span className="tabular text-xs text-muted">{v.text} in 24 h</span>
                        </div>
                      ))}
                      {quiet.length > 0 && <Row icon={CirclePause} tone="off" title={`${quiet.length} ${quiet.length === 1 ? "network is" : "networks are"} set up but quiet`} text={quiet.map((v) => v.name).join(", ")} />}
                    </Card>
                  </Section>
                )}
              </div>
              <div>
                <Section title="Services" note="Time answering, last 7 days">
                  <Card className="overflow-hidden">
                    {n.services.map((s) => (
                      <div key={s.name} className={ROW}>
                        {s.tone === "ok" ? <CircleCheck className="mt-0.5 size-[18px] shrink-0 text-ok" /> : s.tone === "bad" ? <CircleAlert className="mt-0.5 size-[18px] shrink-0 text-p1" /> : <CircleQuestionMark className="mt-0.5 size-[18px] shrink-0 text-faint" />}
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{s.name}</span>
                          <span className="block text-xs text-muted">{s.tone === "off" ? "No numbers from Prometheus" : s.about}</span>
                        </span>
                        {s.week !== null && <span className="tabular text-xs text-muted">{s.week}%</span>}
                      </div>
                    ))}
                    {n.bgp && (
                      <div className={ROW}>
                        <RouterIcon className={cn("mt-0.5 size-[18px] shrink-0", TONE[n.bgp.up === n.bgp.of ? "ok" : "warn"])} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">Address sharing</span>
                          <span className="block text-xs text-muted">Servers telling the router where apps are</span>
                        </span>
                        <span className="tabular text-xs text-muted">{n.bgp.up} of {n.bgp.of}</span>
                      </div>
                    )}
                  </Card>
                </Section>
                <Section title="Wi-Fi">
                  <Card className="overflow-hidden">
                    {!n.wifi.length && <Row icon={CircleQuestionMark} tone="off" title="No access points found" text="No numbers from the Wi-Fi controller" />}
                    {n.wifi.map((a) => <Row key={a.name} icon={a.online === false ? WifiOff : Wifi} tone={a.online === null ? "off" : a.online ? "ok" : "warn"} title={a.name} text={a.online === null ? "Not known right now" : a.online ? `${a.clients.length} ${a.clients.length === 1 ? "device" : "devices"}` : `Offline for ${a.gone}`} onClick={open.show(`wifi-${a.name}`)} />)}
                  </Card>
                </Section>
                <Section title="Open to the internet">
                  <Card className="overflow-hidden">
                    {n.exposed ? <Row icon={Globe} tone="off" title={`${n.exposed.length} apps have a public address`} text={`${n.exposed.slice(0, 4).map((e) => e.name).join(", ")}${n.exposed.length > 4 ? " and more" : ""}`} onClick={open.show("public")} /> : <Row icon={Globe} tone="off" title="Public addresses" text="Atlas can't read its database" />}
                    <Row icon={Cloud} tone={!n.tunnel ? "off" : n.tunnel.up ? "ok" : "bad"} title={!n.tunnel ? "Cloudflare tunnel" : n.tunnel.up ? "The Cloudflare tunnel is up" : "The Cloudflare tunnel is down"} text={!n.tunnel || n.tunnel.requests === null ? "No numbers from Prometheus" : `${fmt.format(Math.round(n.tunnel.requests))} requests in 24 hours${n.tunnel.errors === null ? "" : `, ${n.tunnel.errors >= 1 ? fmt.format(Math.round(n.tunnel.errors)) : "no"} server errors`}`} />
                  </Card>
                </Section>
                <Section title="Blocked inside the cluster">
                  <Card className="overflow-hidden">
                    <Row icon={Ban} tone="off" title={n.blocked === null ? "Blocked traffic" : `${fmt.format(Math.round(n.blocked))} packets dropped in 24 hours`} text={n.blocked === null ? "No numbers from Prometheus" : "Our network rules stopped these. What is normal is not known yet."} />
                  </Card>
                </Section>
              </div>
            </div>
            {ap && <WifiSheet a={ap} url={n.wifiUrl} onClose={open.close} />}
            {open.is("public") && n.exposed && (
              <ListSheet title="Open to the internet" text="All of them come in through Cloudflare" onClose={open.close}>
                {n.exposed.map((e) => <Line key={e.name} name={e.name} text={e.hosts.join(", ")} value="" />)}
              </ListSheet>
            )}
          </>
        );
      }}
    </LabFrame>
  );
}

/** Side by side on a computer, top to bottom on a phone. */
function Path({ n }: { n: Network }) {
  const good = n.internet.up !== false;
  return (
    <div className="flex flex-col md:flex-row md:items-start">
      {n.path.map((p) => (
        <Fragment key={p.name}>
          {p.link && (
            <div className={cn("tabular ml-3 border-l-2 py-1.5 pl-6 text-xs text-muted md:mt-3 md:ml-0 md:flex-1 md:border-t-2 md:border-l-0 md:px-1 md:pt-1.5 md:text-center", p.name === "Router" && !good ? "border-p1" : "border-ok")}>
              <div>{mbps(p.link.out)} {p.name === "Router" ? "down" : "out"}</div>
              <div>{mbps(p.link.back)} {p.name === "Router" ? "up" : "back"}</div>
            </div>
          )}
          <div className="flex items-center gap-3 py-1 text-sm md:w-24 md:flex-col md:gap-1.5 md:py-0 md:text-center">
            <Logo icon={p.icon} line={Globe} />
            {p.name}
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function WifiSheet({ a, url, onClose }: { a: AccessPoint; url: string | null; onClose: () => void }) {
  return (
    <ListSheet title={`${a.name} access point`} text="UniFi" icon={<Logo icon="unifi.png" className="size-9" />} onClose={onClose}>
      {a.online === false && (
        <ul className="text-sm">
          <li className="flex items-start gap-2.5 py-2"><WifiOff className="mt-px size-[18px] shrink-0 text-p3" />UniFi lost contact {a.gone} ago</li>
          {a.used === false && <li className="flex items-start gap-2.5 py-2"><Wifi className="mt-px size-[18px] shrink-0 text-faint" />No device has used it in the last 7 days</li>}
          <li className="flex items-start gap-2.5 py-2"><Wrench className="mt-px size-[18px] shrink-0 text-faint" />Look in UniFi first: after a reset it has to be adopted again. Then check its power and cable.</li>
        </ul>
      )}
      {a.online === null && <p className="py-2 text-sm text-muted">The Wi-Fi controller isn't answering, so Atlas can't tell.</p>}
      {a.online && !a.clients.length && <p className="py-2 text-sm text-muted">No devices right now.</p>}
      {a.clients.map((c, i) => <Line key={`${c.name} ${i}`} name={c.name} text={signalText(c.signal)} value={`${c.signal} dBm`} />)}
      {url && <OpenLink to={url} home>Open UniFi (at home)</OpenLink>}
    </ListSheet>
  );
}
