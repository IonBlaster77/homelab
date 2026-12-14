# Harbor

The homelab's container registry. Two jobs:

1. **Pull-through cache** for the public registries the cluster pulls from
   (Docker Hub, ghcr.io, quay.io, registry.k8s.io, ...). The first pull of an
   image fetches it from upstream and keeps a copy; later pulls are served
   locally. Protects against Docker Hub rate limits, internet outages and
   upstream images disappearing. Talos nodes use it as their registry mirror,
   with fallback to the real registry if Harbor is down.
2. **Private registry** for images built in-cluster (Argo Workflows).

| | |
|---|---|
| **URL** | https://registry.jupitertech.net (web UI + registry API). **LAN-only**: AdGuard rewrite, no Cloudflare record |
| **Chart** | [`harbor`](https://github.com/goharbor/harbor-helm) from `helm.goharbor.io`, version pinned in `kustomization.yaml` (`helmCharts`) |
| **Namespace** | `harbor` (PSA `restricted`) |
| **Storage** | Image store 150Gi `longhorn-nvme-single` PVC, but **2 replicas** set on the Longhorn volume (NVMe, talos3 + talos4; see Gotchas); job logs 1Gi on `longhorn-ssd` |
| **Database** | CloudNativePG `harbor-db` (2 × 5Gi NVMe), database `registry` |
| **Redis** | The HA Redis via Sentinel (`kubernetes/platform/databases/redis`, master `mymaster`, DB indexes 0, 1, 2, 5) |
| **Depends on** | CloudNativePG, Redis, Longhorn, Gateway, the sops-kustomize plugin with `--enable-helm`, AdGuard (DNS) |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application: this folder through the sops-kustomize plugin. Server-Side Apply |
| `kustomization.yaml` | Renders the Harbor chart (`helmCharts`, values `values.yaml` + `values-secret.sops.yaml`) plus the manifests below |
| `values.yaml` | Chart values: exposure, secrets wiring, storage, external DB and Redis, metrics. Harbor's built-in Trivy is off (see Gotchas) |
| `values-secret.sops.yaml` | Secret chart values (the Redis password), every value encrypted |
| `secret-harbor.sops.yaml` | `harbor-secrets`: fixed internal secrets, registry credentials, initial admin password |
| `secret-harbor-signing.sops.yaml` | `harbor-token`: core's token-signing certificate and key |
| `secret-ghcr-push.sops.yaml` | `ghcr-push`: GitHub token (classic, `write:packages` only) that Harbor uses to copy patched images to GHCR. No pod mounts it; see "Copy of patched images on GHCR" |
| `secret-ghcr-pull.sops.yaml` | `ghcr-pull`: GitHub token (classic, `read:packages` only) for pulling our private GHCR images: Harbor's `ghcr` proxy logs in with it, and the Talos nodes carry the same login. No pod mounts it |
| `namespace.yaml` | Namespace with Pod Security `restricted` |
| `cluster-harbor-db.yaml` | CloudNativePG cluster `harbor-db` (password generated into `harbor-db-app`) |
| `httproute.yaml`, `referencegrant.yaml` | `registry.jupitertech.net` → Harbor's nginx |
| `servicemonitor.yaml` | Prometheus scrapes Harbor's metrics (our own: see Gotchas) |
| `networkpolicy.yaml` | Default-deny; see below |

## Network policy

Default-deny. Harbor's components and its database talk freely inside the
namespace; the Gateway reaches only Harbor's nginx; core, jobservice
and registry may reach **public** addresses on 443/80 (the upstream
registries); Harbor reaches Redis on
6379/26379; CloudNativePG gets operator and API access; Prometheus scrapes
port 8001.

## Gotchas

- **Every chart-generated secret is pinned.** The chart generates random
  secrets and a token certificate on each render and tries to keep them with
  Helm's `lookup()`, which doesn't work under Argo CD. Unpinned, every sync
  would rotate them. All are supplied from SOPS (`values.yaml`, "Secrets").
  `secretKey` encrypts credentials Harbor stores in its database: **never
  change it**, or stored upstream credentials become unreadable.
- **The Redis password is a chart value, not a Secret reference**, for the
  same `lookup()` reason (with `existingSecret` the Redis URLs came out with
  an empty password). It lives in `values-secret.sops.yaml`; if the Redis
  password ever changes, change it there too. It also ends up in Harbor's
  ConfigMaps in-cluster (the chart puts the Redis URLs there).
- **Rendered through Kustomize, not as a Helm source.** That's what lets the
  secret values file be decrypted. It needs `--enable-helm` in the
  sops-kustomize plugin (`bootstrap/argocd-cmp-sops-kustomize.yaml`).
  Renovate reads the chart version from `kustomization.yaml`.
- **Our own ServiceMonitor:** the chart's already has `release: harbor`, and
  adding `release: monitoring` made a duplicate YAML key Kustomize rejects.
- **The migration hook stays off** (`enableMigrateHelmHook: false`): under
  Argo it would be a PreSync Job. Harbor core migrates its schema at startup.
- **The image store has two replicas, set on the Longhorn volume, not the
  StorageClass.** The PVC is still `longhorn-nvme-single`, because a PVC's
  class can't change in place. On 2026-11-07 the Longhorn volume itself
  (`pvc-3b92456f-…`) was raised to `numberOfReplicas: 2`: one copy on talos3
  NVMe, one on talos4 NVMe.
  - **Why:** with one copy, every reboot of its node took Harbor's storage
    offline. Pulls stalled, with EOFs in harbor-core. It also blocked that
    node's drain (Longhorn `block-if-contains-last-replica`).
  - **What it needed:** Longhorn over-provisioning at 150%. Longhorn reserves
    by volume size (150Gi), not by the 57 GB used.
  - **If the PVC is ever recreated:** use `longhorn-nvme-double`, and drop the
    size to about 100Gi.
  - **Speed:** a healthy cache miss runs at about internet speed, and a hit at
    about 500-700 Mbit/s. Slow pulls mean the store is offline or rebuilding.
- **No "token" in file names.** The repo's `.gitignore` has a `*token*`
  safety rule, which silently kept `secret-harbor-token.sops.yaml` out of git
  (Argo then failed: file not found). Hence `secret-harbor-signing.sops.yaml`
  for the `harbor-token` Secret. Check `git check-ignore -v <file>` when a
  new file seems missing.
- **Initial admin login:** user `admin`, password `HARBOR_ADMIN_PASSWORD` in
  `secret-harbor.sops.yaml` (`sops -d` it yourself; it is never printed).
  Sign-in moves to Authentik once the OIDC app exists.
- **Garbage collection runs weekly: Saturdays at 02:00 UTC.** It's set in
  Harbor (Administration → Clean Up, or `PUT /api/v2.0/system/gc/schedule`),
  not in git, because Harbor keeps it in its database.
  - **Settings:** cron `0 0 2 * * 6`, `delete_untagged: false`, 1 worker.
  - **Why it's needed:** the nightly tag-retention policies delete artifacts,
    but only GC frees the layers behind them on disk.
  - **History:** GC had never run until 2026-12-10, so `harbor-registry` had
    grown to 115/147G at about 1.8G a day. The first run freed 84.7 GiB
    (3,298 blobs, 936 manifests), down to 30G.
  - **Untagged artifacts stay.** Proxy-cache pulls by digest and our
    `tag@digest` pins can leave artifacts untagged, and deleting those
    would break a pinned pull until it's fetched again.
  - **If the schedule is ever missing** (for example after a Harbor
    database restore), set it again.
- **Harbor's built-in Trivy is off** (2026-12-15). Vulnerability scanning
  is the Trivy Operator's job (`kubernetes/platform/security/trivy-operator`),
  and the patch workflows run their own Trivy. Harbor's scanner ran no
  scheduled or automatic scans. It rewrote its vulnerability database
  (~0.6 GB/day) on a `longhorn-ssd` volume with a replica on talos1's etcd
  disk, and stalled etcd when it restarted (14 Dec 2026, 2:07am Adelaide).
  The UI's Scan buttons have no scanner now. To turn it back on, see the
  comment above `trivy:` in `values.yaml`.
- **Copy of patched images on GHCR.** If Harbor runs patched images of
  itself, it can't pull them from itself when its pods restart, and no
  patched app can start on a new node while Harbor is down. So Harbor copies
  every image pushed to `homelab/patched/` to
  `ghcr.io/ionblaster77/patched/`, with the same digest. Harbor's own images
  only from 2026-12-12; every patched image since 2026-12-14, for disaster
  recovery. Like the GC schedule, this lives in Harbor's database, not in
  git.
  - **Naming rule:** a patched Harbor component image is `harbor-` plus the
    upstream name without a duplicate prefix: `goharbor/harbor-core` ->
    `harbor-core`, `goharbor/nginx-photon` -> `harbor-nginx-photon`.
  - **Set up by** `scripts/ops/harbor-ghcr-replication.sh`: registry endpoint
    `ghcr-push` (type GitHub GHCR) and replication policy `patched-to-ghcr`
    (filter `homelab/patched/**`). The policy copies images only, on
    every push, and never deletes or overwrites anything on GHCR. `STATUS=1`
    shows the last runs.
  - **Using a copy:** every patched workload references
    `ghcr.io/ionblaster77/patched/<name>:<tag>@sha256:...` (at first only
    the ones that must start without Harbor; all of them since 2026-12-15,
    so any patched app can start on any node while Harbor is down). Check the copy
    exists on GHCR before merging (`crane digest` through Harbor's `ghcr`
    proxy, below): the copy runs right after the push, but a manifest that
    points at a missing copy can't pull.
  - **The packages stay private.** Two read-only logins let nodes pull them:
    - Harbor's `ghcr` proxy-cache endpoint logs in, so pulls through Harbor
      work. Public ghcr.io images are unaffected.
    - every Talos node has a `RegistryAuthConfig` for ghcr.io
      (`talos/talos*.yaml`), so the fallback to ghcr.io works while Harbor is
      down.
  - **Credentials** (both created 2026-12-12, no expiry date):
    - push: `secret-ghcr-push.sops.yaml` (`write:packages`).
    - pull: `secret-ghcr-pull.sops.yaml` (`read:packages`), the same token as
      in the Talos files.
    - To rotate: create the new token and `sops` the file. For the pull
      token, also update the six Talos files and apply them one node at a
      time (no reboot). Then re-run the script and delete the old token on
      GitHub.
  - **Test image:** `ghcr.io/ionblaster77/ghcr-pull-canary:1` (private
    busybox). `talosctl -n <ip> image pull ghcr.io/ionblaster77/ghcr-pull-canary:1`
    checks a node's login, and
    `crane digest registry.jupitertech.net/ghcr/ionblaster77/ghcr-pull-canary:1`
    checks Harbor's. Both were proven on all six nodes on 2026-12-12, before
    Harbor's proxy had the login, so the direct fallback was tested too.
  - **If Harbor's database is ever restored or rebuilt,** run the script again.
