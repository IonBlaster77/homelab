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

What each kind needs that the pod doesn't have today:

- **Sendspin (the ESP32 zones) and Chromecast:** a LoadBalancer IP for ports
  8095, 8097 (audio streams) and 8927 (Sendspin), that IP set as the stream
  server's published address, and network rules both ways for the speakers'
  VLAN. Finding them automatically needs mDNS repeated between VLANs, which
  host networking on VLAN 20 never gave either; otherwise add them by address.
- **AirPlay:** speakers send timing traffic back to the server's own address,
  so expect to need a real LAN address. Either set `hostNetwork: true` again
  (keep it non-root: only the PTP clock is lost, and it falls back to NTP), or
  give the pod its own LAN interface. Test with one speaker first. Both need
  the policy exception back, or a new one.
- **Home Assistant:** an egress rule in its namespace and an ingress rule here,
  both for port 8095.
