// The Network page: the internet connection, the main path, services,
// networks, Wi-Fi, what has a public address, and what the cluster blocks.
// Read from Prometheus and Atlas' own exposure table. Client names and
// signal stay in the cluster: nothing here comes from a file in git.
import type { Point } from "../collector/history.ts";
import { appFor, by, iconOf, missingNotice, num, only, plural, title, type Notice, type Rows, type SavedHistory, type Tone } from "./lab.ts";
import type { AppEntry } from "./start-page.ts";

// The links between our devices, by interface name on the router and switch.
const LINKS = 'interface=~".*PPPoE|bondtrunk|bond-dell|bond-nas"';

export const NETWORK_QUERIES = {
  internetUp: 'min(routeros_interface_running{device="router",interface=~".*PPPoE"})',
  internetWeek: 'min(avg_over_time(routeros_interface_running{device="router",interface=~".*PPPoE"}[7d]))',
  down24: 'sum(increase(routeros_interface_rx_bytes_total{device="router",interface=~".*PPPoE"}[24h]))',
  up24: 'sum(increase(routeros_interface_tx_bytes_total{device="router",interface=~".*PPPoE"}[24h]))',
  rx: `sum by (interface) (8 * rate(routeros_interface_rx_bytes_total{${LINKS}}[5m])) / 1e6`,
  tx: `sum by (interface) (8 * rate(routeros_interface_tx_bytes_total{${LINKS}}[5m])) / 1e6`,
  networks: 'sum by (interface) (increase(routeros_interface_rx_bytes_total{interface=~"VLAN-.*"}[24h]) + increase(routeros_interface_tx_bytes_total{interface=~"VLAN-.*"}[24h]))',
  probes: "min by (target) (probe_success)",
  probesWeek: "min by (target) (avg_over_time(probe_success[7d]))",
  bgp: "max by (peer) (routeros_bgp_peer_established)",
  wifi: "group by (name) (unpoller_device_info)",
  wifiHour: "max by (name) (changes(unpoller_device_uptime_seconds[1h]))",
  wifiDay: "max by (name) (changes(unpoller_device_uptime_seconds[1d]))",
  wifiWeek: "max by (name) (changes(unpoller_device_uptime_seconds[7d]))",
  wifiUsed: "max by (name) (max_over_time(unpoller_device_stations[7d]))",
  controller: "max(unpoller_controller_up)",
  clients: "max by (ap_name, name, oui) (unpoller_client_radio_signal_db)",
  tunnel: "sum(cloudflared_tunnel_ha_connections)",
  requests: "sum(increase(cloudflared_tunnel_total_requests[24h]))",
  serverErrors: 'sum(increase(cloudflared_tunnel_response_by_code{status_code=~"5.."}[24h])) or vector(0)',
  blocked: 'sum(increase(hubble_drop_total{reason="POLICY_DENIED"}[24h]))',
} as const;
export type NetworkRows = Rows<typeof NETWORK_QUERIES>;

export interface PublicApp {
  name: string;
  icon: string | null;
  hosts: string[];
}
export interface AccessPoint {
  name: string;
  /** Null: the controller isn't answering, so nobody knows. */
  online: boolean | null;
  /** How long it has been gone, at least. */
  gone: string | null;
  /** Any device on it in the last week. */
  used: boolean | null;
  clients: { name: string; signal: number }[];
}

export const bytesText = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : b >= 1e10 ? `${Math.round(b / 1e9)} GB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
/** Below this in a day there is only the router talking to itself. */
const QUIET = 1e8;
const SERVICES: [target: string, name: string, about: string, icon: string | null][] = [
  ["adguard-dns", "DNS", "AdGuard", "adguard-home.png"],
  ["kea-ctrl-agent", "DHCP", "Kea", null],
  ["cilium-gateway", "Web gateway", "Every app address goes through it", null],
  ["nas-nfs", "NAS file share", "Media and backups", "synology.png"],
  ["network-switches", "Switches", "All three", null],
];

/** "U6-Lite-Office" -> "Office"; the settings file names the ones that have no place in their name. */
export const placeOf = (name: string, names: Record<string, string>) => names[name] ?? (/^U[\w+]*[- ](?:Lite|Pro|LR|Mesh|IW|Enterprise)[- ](.+)$/i.exec(name)?.[1] ?? name);
/** Devices without a name report their address instead. */
const clientName = (name: string | undefined, maker: string | undefined) => (!name || /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(name) ? (maker ? `Unnamed ${maker.split(" ")[0]} device` : "Unnamed device") : name);

export interface NetworkInputs {
  rows: NetworkRows;
  apps: AppEntry[];
  names: Record<string, string>;
  history: SavedHistory | null;
  /** Workloads with a public address; absent if the database couldn't be read. */
  exposed?: { workload: string; hosts: string[] }[];
}

export function buildNetwork(inp: NetworkInputs, now = new Date()) {
  const { rows, history } = inp;
  const notices: Notice[] = missingNotice(NETWORK_QUERIES, rows);
  const internetUp = only(rows.internetUp);
  const week = only(rows.internetWeek);
  if (internetUp === 0) notices.push({ tone: "bad", kind: "down", title: "The internet connection is down", text: "The router has lost its connection to the provider.", open: null });

  const controller = only(rows.controller);
  const [hour, day, seven, used] = [by(rows.wifiHour, "name"), by(rows.wifiDay, "name"), by(rows.wifiWeek, "name"), by(rows.wifiUsed, "name")];
  const aps = (rows.wifi ?? []).map((s): AccessPoint => {
    const id = s.metric.name ?? "?";
    // Its running time stands still once the controller loses it.
    const online = controller !== 1 || !rows.wifiHour ? null : (hour.get(id) ?? 0) > 0;
    return {
      name: placeOf(id, inp.names),
      online,
      gone: online !== false ? null : seven.get(id) === 0 ? "at least 7 days" : day.get(id) === 0 ? "at least a day" : "at least an hour",
      used: used.has(id) ? used.get(id)! > 0 : null,
      clients: (rows.clients ?? []).filter((c) => c.metric.ap_name === id).map((c) => ({ name: clientName(c.metric.name, c.metric.oui), signal: num(c) })).sort((a, b) => b.signal - a.signal),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  if (controller === 0) notices.push({ tone: "warn", kind: "wifi", title: "The Wi-Fi controller is not answering", text: "Wi-Fi may still work. Atlas can't tell.", open: null });
  for (const a of aps) if (a.online === false) notices.push({ tone: "warn", kind: "wifi", title: `The ${a.name} access point is offline`, text: `UniFi lost contact ${a.gone} ago.${a.used === false ? " No device has used it this week." : ""}`, open: `wifi-${a.name}` });

  const [ok, avg] = [by(rows.probes, "target"), by(rows.probesWeek, "target")];
  const services = SERVICES.map(([target, name, about, icon]) => {
    const up = ok.has(target) ? ok.get(target) === 1 : null;
    if (up === false) notices.push({ tone: "bad", kind: "down", title: target === "network-switches" ? "A switch is not answering" : `${name} is not answering`, text: about, open: null });
    const w = avg.get(target);
    // Never rounds up to 100: a short outage should show.
    return { name, about, icon, tone: (up === null ? "off" : up ? "ok" : "bad") as Tone, week: w === undefined ? null : Math.floor(w * 1000) / 10 };
  });
  const peers = (rows.bgp ?? []).map((s) => ({ name: s.metric.peer ?? "?", up: num(s) === 1 }));
  for (const p of peers) if (!p.up) notices.push({ tone: "warn", kind: "down", title: `${p.name} has stopped sharing addresses`, text: "The router no longer hears app addresses from it. The other servers take over.", open: null });

  const networks = (rows.networks ?? []).flatMap((s) => {
    const m = /^VLAN-(\d+)-(.+)$/.exec((s.metric.interface ?? "").trim());
    return m ? [{ name: m[2]!, id: Number(m[1]), bytes: num(s), text: bytesText(num(s)), quiet: num(s) < QUIET }] : [];
  }).sort((a, b) => b.bytes - a.bytes);

  const [rx, tx] = [by(rows.rx, "interface"), by(rows.tx, "interface")];
  const wan = [...rx.keys()].find((k) => k.endsWith("PPPoE")) ?? "";
  const speed = (m: Map<string, number>, k: string) => {
    const v = m.get(k);
    return v === undefined ? null : v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  };
  const icon = (name: string) => iconOf(inp.apps.find((a) => a.name === name));
  // Each link as the device nearer the internet sees it: out = away from the internet.
  const path = [
    { name: "Internet", icon: null, link: null },
    { name: "Router", icon: icon("Router"), link: { out: speed(rx, wan), back: speed(tx, wan) } },
    { name: "Core switch", icon: icon("Core switch"), link: { out: speed(tx, "bondtrunk"), back: speed(rx, "bondtrunk") } },
    { name: "Dell switch", icon: icon("Dell switch"), link: { out: speed(tx, "bond-dell"), back: speed(rx, "bond-dell") } },
  ];

  const byHost = new Map<string, PublicApp>();
  for (const e of inp.exposed ?? []) {
    const [ns, , name] = e.workload.split("/") as [string, string, string];
    const app = inp.apps.find((a) => a.workload === e.workload) ?? appFor(inp.apps.filter((a) => a.workload?.split("/")[0] === ns), name);
    const label = inp.names[name] ?? app?.name ?? title(name.replaceAll("-", " "));
    const before = byHost.get(label);
    byHost.set(label, { name: label, icon: iconOf(app), hosts: [...new Set([...(before?.hosts ?? []), ...e.hosts])].sort() });
  }
  const down = only(rows.down24);
  const up = only(rows.up24);
  const gone = aps.filter((a) => a.online === false).length;
  const bad = notices.some((n) => n.tone === "bad" && n.kind !== "missing");
  const essential = internetUp === 1 && services.every((s) => s.tone === "ok");
  return {
    at: now.toISOString(),
    headline: bad ? "Part of the network is down" : gone ? plural(gone, "access point is", "access points are").concat(" offline") : essential ? "The network is working" : "Part of the network can't be checked",
    summary: essential ? "The internet, DNS and the web gateway answer." : "",
    notices,
    internet: { up: internetUp === null ? null : internetUp === 1, week: week === null ? null : Math.floor(week * 10_000) / 100, down: down === null ? null : bytesText(down), upload: up === null ? null : bytesText(up), lines: { down: history?.data.down?.[""] ?? ([] as Point[]), up: history?.data.up?.[""] ?? ([] as Point[]) } },
    path,
    nas: speed(tx, "bond-nas") === null ? null : { out: speed(tx, "bond-nas"), back: speed(rx, "bond-nas") },
    services,
    bgp: rows.bgp ? { up: peers.filter((p) => p.up).length, of: peers.length } : null,
    networks,
    wifi: aps,
    wifiUrl: inp.apps.find((a) => a.name === "UniFi")?.url ?? null,
    exposed: inp.exposed ? [...byHost.values()].sort((a, b) => a.name.localeCompare(b.name)) : null,
    tunnel: rows.tunnel ? { up: (only(rows.tunnel) ?? 0) > 0, requests: only(rows.requests), errors: only(rows.serverErrors) } : null,
    blocked: only(rows.blocked),
    historyAt: history?.at ?? null,
  };
}
export type Network = ReturnType<typeof buildNetwork>;
