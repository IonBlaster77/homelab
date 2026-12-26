# Music Assistant

Music server and multi-room audio engine for the whole-home zoned audio
project ([docs/projects/zoned-audio.md](../../../../docs/projects/zoned-audio.md)).
It streams to AirPlay speakers and other players, and Home Assistant controls
it by service name.

| | |
|---|---|
| **URL** | https://music.jupitertech.net (Gateway, behind Cloudflare Access) |
| **Image** | `ghcr.io/music-assistant/server` |
| **Namespace** | `music-assistant` |
| **Storage** | `music-assistant-data`, 10Gi Longhorn RWO, covered by the hourly/daily NAS backups |
| **Depends on** | Gateway (`homelab-gateway`), Longhorn, CoreDNS (reaches Home Assistant by service name) |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application for this folder. Server-Side Apply |
| `kustomization.yaml` | Lists the manifests below |
| `namespace.yaml` | Namespace with PSA `restricted` |
| `deployment.yaml` | The server: non-root on the pod network, `Recreate` strategy |
| `service.yaml` | ClusterIP backend for the HTTPRoute |
| `networkpolicy.yaml` | Default deny, plus the web page in and DNS/internet out |
| `pvc.yaml` | Library, provider credentials, player and zone/group definitions |
| `httproute.yaml` | `music.jupitertech.net` → the Service (lives in the `networking` namespace) |
| `referencegrant.yaml` | Lets that cross-namespace route reach the Service |

## Gotchas

- **No LAN access yet, on purpose.** Until 2026-12-26 it ran as root with
  `hostNetwork` on `talos4`, for AirPlay discovery. It had no players, no
  library and no user accounts, and no speakers were visible from `talos4`
  (VLAN 20; the house is on VLAN 110), so that access did nothing. See
  "Before the first speakers".
- **`Recreate`, never `RollingUpdate`.** A single RWO volume means two
  pods can't coexist, so a rolling update would deadlock.
- **No CPU limit.** Real-time audio mixing under CPU throttling produces
  dropouts and sync drift, so only memory is capped.
- **`own-keys` init container.** Music Assistant resets the permissions of its
  two private keys, which only their owner may do. The step takes ownership of
  keys written by root (before the change, or from a restored backup).

## Before the first speakers

The goal (2026-12-27): iPhones and other devices AirPlay to every zone.
Upstream only supports the server, players and phones on **one VLAN**, so the
plan is to give this pod its own address on the house VLAN (110) and put the
speakers there too.

**`hostNetwork` is not the way back.** The nodes are only on VLAN 20, so phones
on VLAN 110 never saw it. Giving a node a VLAN 110 address instead could send
its replies to house devices, DNS included, around the router.

How each kind of speaker gets AirPlay:

- **Native AirPlay (WiiM, HomePod, Apple TV):** phones play to it directly.
  Music Assistant only needs to reach it for grouping.
- **ESP32 zones (Sendspin):** they can't receive AirPlay. The AirPlay Receiver
  plugin (alpha) announces each chosen player or group to phones and passes
  the audio on. Expect about 5 seconds of delay: fine for music, not for video.

What has to be built (nothing here is tested yet):

1. VLAN 110 tagged on the workers' switch ports, and a VLAN interface with no
   address on each worker (Talos config).
2. A second pod interface on that VLAN (macvlan through Multus, which isn't
   installed). Cilium must allow a second CNI (`cni.exclusive: false`), and
   Multus itself is privileged, so it needs its own policy exception.
3. A fixed address outside the router's DHCP range, set in Music Assistant as
   the published address.
4. Test one speaker and one iPhone before building more zones.

Cilium network policies don't cover that second interface: anything on VLAN 110
can reach every port the pod listens on, including the web page on 8095
without Cloudflare Access. Finish first-time setup and set a login first.

**Home Assistant** also needs an egress rule in its namespace and an ingress
rule here, both for port 8095.
