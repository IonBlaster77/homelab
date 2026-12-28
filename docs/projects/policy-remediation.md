# Policy remediation backlog (Kyverno MS-xx)

**Status:** batches 1-5 and the exceptions done 2026-11-29, batches 6-10 2026-12-13, batches 12-17 2026-12-21/22 (below; Atlas 94.76% → ~99%). Everything else is listed here
with what it needs, so it can be picked up one item at a time. The rules are
in [`manifest-standards.md`](manifest-standards.md) and
[`kubernetes/platform/security/kyverno/README.md`](../../kubernetes/platform/security/kyverno/README.md).
All policies are still Audit: nothing here blocks anything yet.

Numbers are workloads (Deployments, StatefulSets, DaemonSets, CronJobs) from
the PolicyReports on 2026-11-29, not report rows. The Compliance tile now
comes from the Atlas collector, which folds Pods and ReplicaSets up to their
workload the same way (and skips 0-replica rollout ReplicaSets), so its
numbers are workload results too: score = pass / (pass + fail) over
`atlas_policy_workloads`. Raw `kubectl get policyreports` fail counts are
several times higher.

## Batch 1: done (low risk, no design change)

| Rule | What changed | Risk taken |
|---|---|---|
| MS-14 token mount | 33 workloads set `automountServiceAccountToken: false`. Each one ran on a ServiceAccount with **no RBAC at all** (or an empty Role), so the token could do nothing. 4 real API users (atlas-collector, infra-mcp, node-uncordon, coredns) set `true`: what they already had | Pod restarts only. The 6 AI tool pods (hermes, crawl4ai, playwright-mcp, research-worker, searxng, searxng-mcp) already had `false` on their ServiceAccount; the pod field now says so too |
| MS-15 own ServiceAccount | 34 workloads moved off `default` to a `serviceaccount-<app>.yaml` of their own, no RBAC, no token. No `default` ServiceAccount had pull secrets or bindings, so nothing they relied on moved | Pod restarts only |
| MS-11 PSA label | `enforce` label on authentik, cloudflared, kea, pgadmin, streamystats (namespace.yaml) and cert-manager, cnpg-system, homepage (`managedNamespaceMetadata`). Each level is the strictest that every pod already meets, checked with `kubectl label --dry-run=server` (the apiserver lists any pod that would fail). `warn: restricted` added to show what is left | None for running pods (PSA never evicts). A *new* pod below the level would be refused, which is the point |
| MS-24 exposure | `homelab/exposure` reason on all 10 LAN-facing Services except argocd-server and longhorn-frontend (below) | None (an annotation) |
| MS-16 registries | Trivy operator, Trivy server and the patch-image workflow's Trivy steps: `mirror.gcr.io` → `docker.io` (Harbor-mirrored). `mirror.gcr.io` is Google's copy of Docker Hub: both return the same digest (`trivy:0.76.2` sha256:8f6bb947…, `trivy-operator:0.36.1` sha256:05191a51…). The workflow steps are also pinned by digest (MS-17) | Pod restarts; same bytes |

## Batch 2: done (low risk, no behaviour change)

590 -> 517 failing workload results (73 closed, 0 new; PolicyReports
2026-11-29). One app, or a few pods of one kind, per push, each checked
healthy before the next.

| Rule | What changed | Risk taken |
|---|---|---|
| restrict-seccomp-strict | `seccompProfile: RuntimeDefault` on the pod securityContext of 33 workloads (own manifests and chart values: Trivy, Loki, homepage, pgadmin, authentik, snapshot-controller via a kustomize patch in its app.yaml). Every kubelet already has `seccompDefault: true` (`/configz` on all six nodes), so each pod already ran under RuntimeDefault; the manifest now says so | Pod restarts only |
| MS-08 restricted, rest | trivy-server, trivy-operator, flaresolverr, seerr and streamystats already ran non-root with no capabilities (`/proc/1/status`: uid 65534, 10000, 1000, 1000, 1001; CapEff 0). Now declared: `runAsNonRoot`, `runAsUser`/`runAsGroup` as they ran, `allowPrivilegeEscalation: false`, drop ALL | Pod restarts; flaresolverr was tested with a real solve afterwards |
| MS-03 requests | 17 workloads, sized from 7-day Prometheus peaks: mostly init containers and sidecars (hermes x7, home-assistant, playwright-mcp, redis, node-uncordon, argocd install-sops, Grafana download-dashboards, Prometheus/Alertmanager config-reloader, Loki rules sidecar), plus homepage (was BestEffort: 25m / 256Mi), mikrotik-exporter, log-digest, trace-retention, hubble-relay/ui, snapshot-controller. Requests only, no new limits | Scheduling only. Init-container requests sit below the app containers', so the pod's effective request is unchanged |
| MS-07 probes | blackbox-exporter, unifi-poller, mikrotik-exporter, image-update-exporter, routeros-patch-check, redis-exporter, infra-mcp, playwright-mcp, research-worker, hermes-webui, gluetun (readiness). Readiness on an endpoint checked from inside the cluster first (TCP where HTTP would hit the router or a host check); liveness is TCP/HTTP every 30 s with 5 failures allowed (~2.5 min down) | No restarts in the 4+ minutes after each rollout. The gluetun readiness probe takes qbittorrent out of its Service while the VPN is down, which is intended |
| MS-16 | argocd-redis: `ecr-public.aws.com` -> `public.ecr.aws` (same registry and digest, only this name is mirrored). Synced on its own (Argo CD syncs by hand) | Pod restart |

Left from these rules, and why:

- **No port to probe (MS-07):** hermes-agent, unpackerr, adguard-sync, node-uncordon's `pause`. unpackerr and adguard-sync can expose a health or metrics endpoint (a config change, then probe it); `pause` needs an exception.
- **Chart containers (MS-07):** Argo CD, cert-manager, Kyverno, Grafana sidecars, Loki, the config-reloader, nextcloud, langfuse-worker, alloy, Longhorn: chart values or exceptions, one chart at a time.
- **pgadmin (MS-08):** done 2026-12-13. The image's entrypoint already handles restricted contexts: with no_new_privs it runs plain python on 8080 instead of the file-capability copy on 80. `containerPorts.http: 8080` (the Service stays on 80, targetPort is the named port), `PGADMIN_DISABLE_POSTFIX` (it starts postfix with sudo; nothing relays its mail), and `PGADMIN_CUSTOM_CONFIG_DISTRO_FILE=/tmp/config_distro.py` so the generated config leaves the read-only root. The chart adds the `/tmp` and `/var/log/pgadmin` emptyDirs itself when `readOnlyRootFilesystem` is set.
- **Running as root (MS-08):** homepage, hermes, research-worker, home-assistant, adguard-sync, arr-dashboard, unpackerr, job-server, ollama, the exporters: each needs its volume ownership checked before `runAsNonRoot`.

A YAML lesson from this batch: `kubectl apply --dry-run=server` accepts a
duplicate key (the second wins), while Argo CD's kustomize build refuses
the whole app. A second pod `securityContext:` key in CoreDNS (the file had
`securityContext: {}` further down) stopped the kube-system app rendering
until fixed (d3543c50); nothing was applied meanwhile. Build the app (or the
file in a scratch kustomization) before pushing.

## Batch 3: done (2026-11-29)

517 -> 496 failing workload results (21 closed, 0 new).

| Rule | What changed | Notes |
|---|---|---|
| MS-14, MS-15, seccomp, MS-03 | `adguard-primary`, `adguard-replica`, `kea-dhcp4`: own ServiceAccount, no token, RuntimeDefault seccomp; Kea's `db-schema` init container 10m / 16Mi | One pod per push. The DNS VIP (10.77.20.53) is L2-announced from one node and BGP-advertised from every node with a ready pod (`externalTrafficPolicy: Local`): restart the pod **not** holding the `cilium-l2announce-adguard.adguard-dns` lease first. A half-second query loop from VLAN 110 saw no gap from either restart (its only misses were a 56 s periodic drop on that client's path, also seen with nothing changing). Kea had no leases in its database and none logged in 7 days, so its restart touched no clients |
| MS-14 (`true`) | cert-manager controller, webhook, cainjector (chart values); VPA recommender and descheduler (kustomize `patches` on their `helmCharts`); snapshot-controller (its app.yaml patch). All already mounted the token by default | cnpg, barman-cloud, metrics-server and argo-workflows charts have no value for it and are Helm sources in Argo CD (no kustomize step): exception, or move them to `helmCharts` |
| MS-13 | `readOnlyRootFilesystem: true` on blackbox-exporter, mikrotik-exporter, unifi-poller, log-digest | Checked first: no files written since start, stdout-only logging, a pipes-only script. log-digest tested with a throwaway Job from its own spec (curl to Loki OK, writes refused) |
| MS-11 | `argocd` namespace: `enforce: restricted` via `managedNamespaceMetadata` | Every pod and the redis-secret-init hook Job already met it; applied with a no-prune sync |

## Batch 4: our own images pinned by digest (2026-11-29)

Every plain-manifest image without a digest (29 lines, 23 workloads plus the
Longhorn PostSync hook and three Argo Workflows templates) now reads
`tag@sha256:...`. Each digest came from the registry for that tag and matched
the running pod's imageID, so no bytes changed; Renovate updates tag and
digest together. MS-17 79 -> 56. One app per push; AdGuard one pod at a
time: each restart lost one or two DNS queries from a client on another
VLAN (the BGP path to the VIP shifting as a pod leaves or rejoins), never a
run of failures.

Chart images, low-risk group (same day): cert-manager (4 images), Kyverno
(3), Barman Cloud plugin, Trivy operator + Trivy (server and scan jobs), VPA
recommender, descheduler, homepage, authentik, Argo Workflows server and
controller. Each is `repository` + `tag: "vX@sha256:..."` in values.yaml (the
registry spelled out where the chart splits it, so Renovate looks it up in
the right place) and a `renovate.json` group per chart, so a chart bump and
its pinned images land in one PR instead of the chart moving and the image
staying behind. Checked after each: rollout, errors, and the app working
(certificates, Kyverno policies ready, no Postgres pod restarted and no WAL
archive failures, a Trivy scan job on the pinned image, VPA
recommendations, homepage 200, authentik ready).

Second chart batch (same day): Loki and its rules sidecar, alloy, the
Prometheus operator and config-reloader, Grafana with its sidecars and
dashboard downloader, kube-state-metrics, node-exporter. Two charts copy the
tag somewhere a digest cannot go, which showed up only after pushing:

- **alloy** puts `image.tag` in the `app.kubernetes.io/version` label (Argo
  CD's server-side diff failed; nothing applied). Use `image.digest`.
- **node-exporter** (via kube-prometheus-stack's `image.distroless`) appends
  `-distroless` after the tag, giving `tag@sha256:...-distroless`: one pod hit
  InvalidImageName and the Argo CD sync hung waiting for it. Use the
  subchart's `image.digest`. Before any chart pin: render, read the *full*
  image strings, grep labels and version fields for `sha256`, and
  server-side dry-run the render.
- **Prometheus and Alertmanager** were left unpinned here because the chart
  copies their tag into the CR `version`, which must be a plain version.
  Pinned 2026-12-26: `tag@sha256` in the image, plus the chart's separate
  `version` value, both bumped by Renovate in one group.

Harbor (MS-15): one ServiceAccount per component (`serviceaccounts.yaml`),
no token.

Left for MS-17 (~30): Longhorn 12, Harbor 7, Argo CD 7 (manual sync),
Cilium/hubble (manual sync), Prometheus and Alertmanager (above),
metrics-server, Matrix, Forgejo, and (snapshot-controller done in batch 7):

- **CNPG operator: needs a window.** Its image name is passed to every
  Postgres pod (`OPERATOR_IMAGE_NAME`, the bootstrap init container in all
  38 pods), so adding a digest would roll all 19 clusters with a switchover
  each. Do it with the next CNPG upgrade, which rolls them anyway.
- **Barman sidecar image:** same reason, injected into every Postgres pod.
- **Longhorn:** pin at its next chart upgrade, when its pods restart anyway.

## Batch 5: Hubble recording, non-root, Secret access (2026-11-29)

- **Hubble flow metrics for MS-10:** all Hubble metrics moved to Cilium's
  dynamic exporter (ConfigMap `cilium-dynamic-metrics-config`, reloaded
  without agent restarts; enabling it rolled the agents once). New:
  `hubble_port_distribution_total` by source/destination workload and
  namespace and port, new-direction flows only (about 2,100 series), and
  `dns` by source workload (only for pods already behind Cilium's DNS proxy,
  so FQDN egress for other namespaces still needs a DNS visibility rule when
  writing their policies). Kept 60 days. Started 2026-11-29: write the
  MS-10 policies from it from 2026-12-06.
- **NodePort evidence (MS-24) is not in Hubble:** a test request to a
  NodePort and to the LoadBalancer IP both reached the pod SNATed from a
  node IP, indistinguishable. Use the router (log connections to the node
  IPs on 30000-32767) or a config review of LAN devices instead.
- **Non-root (MS-08):** unifi-poller and blackbox-exporter (65534; blackbox
  has no ICMP module), unpackerr (1032:100, the media share's owner),
  arr-dashboard (1000:1000, its rootless mode), job-server (65534). Still
  root, each needing more than a user change: ollama (model store owned by
  root), homepage (writes inside the image), adguard-sync (linuxserver.io;
  done in batch 9), research-worker (sshd), hermes, home-assistant.
- **Secret access (MS-22):** kube-state-metrics drops its `secrets`
  collector (nothing used `kube_secret_*`); Grafana's sidecars and Loki's
  rules sidecar watch ConfigMaps only and bind to the shared ConfigMaps-only
  ClusterRole `grafana-sidecar-configmaps` (a binding's roleRef cannot change,
  so the old binding had to be deleted for Argo CD to recreate it); alloy's
  RBAC lists only the components its config uses. Left: argo-workflows-server
  (its UI reads Secrets in workflow namespaces; narrowing it means choosing
  those namespaces).

## Batch 6: exception gaps and Talos-owned objects (2026-12-13)

Baseline from Atlas that day: 4,835 pass / 576 fail = 89.36%. This batch
changes only Kyverno objects, no workloads:

| Change | Results | Why it is by design |
|---|---|---|
| `longhorn-data-plane` + `instance-manager`, `weekly-backup` | 48 | The instance managers run every volume's engine and replica (privileged, host `/`), and longhorn-manager creates them, not the chart; the weekly RecurringJob was added on 2026-12-04, after the exception |
| New `talos-control-plane` (mirror pods only) | 33 | Talos writes the apiserver, controller-manager and scheduler static pods; host network, Talos host paths and localhost probes are not configurable. They already run non-root with all capabilities dropped |
| `node-exporter-host` + `disallow-host-ports` | 1 | In the host network the API server sets hostPort = containerPort (9100) |
| MS-18 skips Talos's `default/talos` Service | 1 | Talos creates it for `kubernetesTalosAPIAccess` (etcd-backup); name and namespace are Talos's |

These are exceptions and skips, not fixes: the checks leave the score's
total rather than turning green, and Atlas records them as resolved
`fixed` (see the exceptions README). Expected after sync: about 494 fail,
90.7%.

Real fixes in the same push of work (separate PRs):

- **PostSync hook Jobs** `kea-grafana-grants` and `adguard-dns-rewrites`
  failed 8 rules each (16): own ServiceAccount with no token, restricted
  Pod Security (non-root: nobody for psql, the image's own curl_user
  100:101 for curl; seccomp RuntimeDefault; no privilege escalation; drop
  ALL), read-only root filesystem, requests. Checked first with throwaway
  pods using the same settings and read-only commands (a `select` on kea-db,
  a GET of the rewrite list): both ran. The hooks re-run on the next sync,
  which is the real test.

## Batch 7: small real fixes (2026-12-13)

Starting point: Atlas 91.70% (433 open, of which 63 are argo-builds Workflows
that expire 24h after they finish). One app per PR, health-checked before the
next. Each spec was checked first with `kyverno apply` of the live policies
on the rendered pod and a server-side dry run.

| App | What changed | Results |
|---|---|---|
| snapshot-controller | Non-root (65532), read-only root, drop ALL, no privilege escalation; image pinned by digest; `--http-endpoint=:8080` and liveness/readiness on `/healthz/leader-election` (fails only on a leader that stopped renewing). Renovate's `renovate: datasource` regex now captures an `@sha256:` digest after the version, so the bump replaces both | 6 (workload now clean) |
| node-uncordon (#908) | Non-root (65532), read-only root (kubectl cache in `HOME=/tmp`, an emptyDir), drop ALL, no privilege escalation. MS-07 stays: the pause container has no port or shell to probe | 4 |
| metrics-server, kyverno-cli (#910) | Digest pins in chart values (`tag: "vX@sha256:..."`); kyverno-cli joined the kyverno Renovate group. The CRD-migration hook only changes on a sync, so it needed a manual sync (see note below) | 2 |
| vpa, descheduler (#911) | Default-deny CNP plus egress to kube-apiserver :6443, the only flow in 7 days of Hubble metrics. Tested: API 200, DNS and internet blocked | 2 |
| searxng, searxng-mcp (#914) | Read-only root; searxng's SQLite caches go to a `/tmp` emptyDir | 2 (both clean) |
| nextcloud-redis (#918) | Read-only root (cache only, `/data` emptyDir) | 1 (clean) |
| streamystats, job-server (#919) | Read-only root; `/tmp` and `.next/cache` emptyDirs | 2 (both clean) |
| langfuse web, worker (#921) | Read-only root via `langfuse.securityContext`; `/tmp` and `node_modules/.cache` (jiti) via `langfuse.extraVolumes` | 2 (both clean) |
| infra-mcp (#920) | Read-only root; pip unpacks in a `/tmp` emptyDir, installs to `/home/app` (already one) | 1 (clean) |
| playwright-mcp (#915) | Read-only root on server and install init container; `/tmp` emptyDir for npm, the browser download and Chromium's temporary profiles | 1 (clean) |
| argo-workflows server, pgadmin4 (#912) | `server.livenessProbe.enabled`; pgadmin `serviceAccount.create` and `runAsNonRoot` (already uid 5050) | 3 |
| redis (#917) | Read-only root for redis and Sentinel (were explicitly `false`; nothing needed it) | 1 (clean) |
| authentik server, worker (#913) | Server on its own `authentik-server` ServiceAccount with no token (it never used the API); worker's existing `authentik` account and token mount named explicitly | 3 |
| seerr, arr-dashboard, recyclarr (#922) | Read-only root; emptyDirs for `/tmp`, seerr's `~/.npm` and both Next.js `.next/cache` dirs. Tested first in throwaway pods (PVCs as emptyDirs, a throwaway Postgres, recyclarr `sync --preview`), which found seerr's image cache: Next.js creates `/app/.next/cache` on the first `/_next/image` request, and without the mount every optimized image logged a cache-write error. After merge the CronJob's manual sync reported `changes: none` | 4 (all clean) |

Not low-hanging after all (checked 2026-12-13): **crawl4ai** writes its DB,
cache, config and Playwright browsers under `/home/appuser` (1.4G in the
image) and `/tmp`; **flaresolverr** writes under `/app` (a patched
chromedriver, pycache, the Chromium profile). Both need per-path mounts.

Notes:
- **A Redis roll can leave langfuse-worker stuck** on its old Sentinel
  clients; check its logs after any Redis restart (redis README).
- **Hook-only chart changes don't sync** (kyverno's migration Job): a manual
  sync started by patching the Application's `operation` must repeat the
  app's `syncOptions` (ServerSideApply), or it client-side applies and the
  big CRDs fail on annotation size.

## Batch 8: exposure, pgadmin, LSIO non-root (2026-12-13)

Starting point: Atlas 93.31%; after the merges below, 93.66% (12:05Z, before Kyverno's
hourly rescan). Same method as batch 7: one PR at a time,
`kyverno apply` and a server dry run first, throwaway pods for anything
that changes how an app starts.

| App | What changed | Results |
|---|---|---|
| authentik-ldap, authentik-radius, home-assistant-lan, log-receiver, forgejo-ssh (#931) | `allocateLoadBalancerNodePorts: false` (forgejo through a kustomize patch), then the old NodePorts removed by hand (MS-24 below). All LB IPs still answer, BGP still advertises them, and Talos node logs (`{job="talos"}`) kept arriving from all six nodes | 5 |
| pgadmin4 (#932) | Drop ALL, no privilege escalation, read-only root. Its entrypoint already handles restricted contexts (plain python on 8080), so `containerPorts.http: 8080` with the Service still on 80, postfix off, `config_distro.py` in `/tmp` | 3 (workload clean) |
| pgadmin namespace (#934) | Default deny plus DNS, Postgres 5432 to CNPG pods, and UI ingress from the Gateway and Homepage on the named port. Upgrade check off (no internet egress). Tested in a throwaway namespace: allowed flows pass, internet, kube API and other namespaces blocked | 1 |
| cilium-secrets namespace (#935) | `secretsNamespaceLabels` in the Cilium values sets PSA `restricted`. The rendered chart differs by that one line, and only `Namespace/cilium-secrets` was synced (the app is manual sync); no Cilium pods restarted | 1 |
| nextcloud (+ cron), forgejo (#936) | Own ServiceAccounts with no token (MS-14/MS-15). Neither app can reach the API today anyway: their default-deny policies only let the CNPG pods through (curl from the app pods times out, from the DB pod it connects). Kustomize patches put the fields on the pod specs, since neither chart sets them there | 6 |
| prowlarr (#937) | Non-root (1000:1000) and read-only root: the linuxserver.io recipe below. Tested in a `restricted` namespace with SQLite, then with the exact manifest against a throwaway Postgres | 4 (workload clean) |
| CoreDNS (#923) | `runAsNonRoot` (the image already runs as 65532) and memory request 70Mi → 96Mi by the sizing method (7-day p99 81Mi × 1.15). 70Mi had fired `CriticalPodOverMemoryRequest` after the control-plane reboots. Rolling restart, DNS answered throughout | 1 (workload clean) |
| kea-dhcp4 (#924) | Liveness probe: the same TCP check on the control API as readiness, slower (20s period, 3 failures). Kea isn't the LAN's DHCP server yet (the router is), so the restart affected no clients | 1 |

Found along the way:
- **pgAdmin has no saved servers**, and Hubble shows no traffic from it in 7
  days: nobody has used it yet.
- **Home Assistant was never onboarded** (`/api/onboarding`: all steps
  false). `ha.jupitertech.net` returns 400 through the Gateway because its
  `http` integration has no `trusted_proxies`.
- **argo-workflows server and controller (MS-14):** the chart has no way to
  set `automountServiceAccountToken` on the pod spec, and Argo CD can't patch
  a Helm-repo source. They need a chart change or an exception (both use the
  API, so the value would be `true`).

## Batch 9: NodePorts, LSIO non-root, gluetun (2026-12-13)

Starting point: Atlas 93.57% (the weekly-trim CronJob added 10 fails
after batch 8). After the merges: 4,781 pass / 319 fail = 93.75% at 14:10Z,
before Kyverno's hourly rescan. Same method: one PR at a time, a health
check after each, throwaway pods with the exact manifest first.

| App | What changed | Results |
|---|---|---|
| Longhorn weekly-trim (#940) | Added to the `longhorn-data-plane` exception: the filesystem-trim RecurringJob runs the longhorn-manager image like the backup jobs | 6 |
| adguard-dns, kea-dhcp4 (#941) | `allocateLoadBalancerNodePorts: false`, then the old NodePorts removed by hand (MS-24 below) | 2 |
| homelab-gateway (#942) | Own GatewayClass `cilium-homelab` with a CiliumGatewayClassConfig, and the IP pin in `spec.infrastructure.annotations` (MS-24 below). Tested first on throwaway Gateways, including a replica of the live state | 1 |
| radarr, sonarr, bazarr, nzbget (#943–#946) | The linuxserver.io recipe (MS-13 below) as 1032:100, without `fsGroup`. Tested against a throwaway Postgres (tables created, root folders on `/data` accessible, backups written). Live: same libraries, root folders and download clients | 16 |
| adguard-sync (#947) | The recipe as 1000:1000, plus readiness (`/healthz`) and liveness (TCP) on its API port 8080. The startup sync after the merge succeeded | 5 |
| qbittorrent (#948) | qbittorrent container: the recipe as 1032:100, set per container. gluetun: `allowPrivilegeEscalation: false`; it stays root, now recorded in the `gluetun-vpn` exception. Tested with a fake WireGuard endpoint (192.0.2.10, random keys): firewall up, kill switch holds, web UI reachable through it. Live: same Netherlands exit, downloads resumed | 2 of 3 |

Found along the way:
- **gluetun must run as root.** Kubernetes gives an added capability only to
  root: a uid 1000 container with NET_ADMIN added had CapEff 0 and
  `ip link add` was refused (containerd 2.3.8 sets no ambient
  capabilities). Its read-only root (MS-13) stays open. Its DNS step runs
  only once the tunnel is up, and a test copy can't use the live WireGuard
  key without breaking the live tunnel, so it can only be tried on the live
  pod.
- **adguardhome-sync's `/healthz` stays 200 when every sync fails.** Sync
  errors show only in its log and on `/api/v1/status`.
- **The Cilium Gateway Service takes annotations only from
  `spec.infrastructure.annotations`**, and Service settings only from a
  CiliumGatewayClassConfig on the GatewayClass (gateway README).
- **The ~1% DNS timeouts seen from WSL** during #941 were my client's own
  path: over the same 90s, WSL lost 3 of 304 queries to 1.1.1.1, while
  queries to 10.77.20.53 lost none, from WSL or from a pod.

## Batch 10: authentik, Matrix digests, probes, four namespace policies (2026-12-13)

Starting point: Atlas 93.85% (312 fails) at 14:30Z. All nine PRs merged
21:30–21:59Z, one at a time with a health check after each. The score at
22:05Z (92.03%, 440 fails) reflects neither these merges (Kyverno rescans
hourly) nor tonight's 18 patch-build Workflows in argo-builds (about 128
fails; they expire 24h after creation).

| App | What changed | Results |
|---|---|---|
| Loki (#958) | Liveness on Loki as TCP on `http-metrics`, not `/ready` (which fails during WAL replay after a restart), and `/healthz` on 8080 probes for the `loki-sc-rules` sidecar | 1 |
| Prometheus, Alertmanager (#960) | Probes on the operator-generated `config-reloader` (`/healthz` on `reloader-web`), via a container of the same name in `prometheusSpec.containers` / `alertmanagerSpec.containers`; the operator merges it by name | 2 |
| Nextcloud (#961) | TCP probes on php-fpm (9000) through a kustomize patch; a 30-minute startup probe, because the entrypoint upgrades Nextcloud before php-fpm listens | 1 |
| Matrix (#957) | Element's images from `ghcr.io/element-hq` (same digests as `oci.element.io`) and haproxy from Docker Hub, all pinned by digest. Separate `tag` and `digest` values with a Renovate regex manager, like Alloy (`tag@digest` breaks the chart's version label) | 10 |
| authentik server, worker (#956) | uid 1000, non-root, read-only root, drop ALL, no privilege escalation; emptyDirs for /tmp, /data and /media. Tested against a throwaway Postgres first. Live: same SSO flow, Nextcloud's OIDC redirect, embedded outpost | 8 |
| homepage (#962) | Default deny plus DNS, kube API, widget targets by namespace and pod port, Music Assistant on the host network, world 80/443 and the NAS DSM | 1 |
| kea (#964) | Default deny plus DHCP from the five relay addresses and remote nodes (SNAT load balancing), the unauthenticated API for Homepage and the blackbox probe only, and the database's operator, backup, metrics and reader traffic | 1 |
| cert-manager (#966) | Default deny plus kube API, DNS, ACME and Cloudflare on 443, the DNS-01 resolvers (1.1.1.1/8.8.8.8:53), webhook ingress from the API server, metrics | 1 |
| cnpg-system (#967) | Default deny plus kube API, DNS, intra-namespace (operator to plugin), the operator to every instance manager on 8000, webhook ingress from the API server, metrics. The cnpg app now renders its folder too (kustomization) | 1 |

Each network policy was first tested in throwaway namespaces with stand-in
pods carrying the same labels. After each merge, checks included a Homepage
sweep (site monitors and widget proxies, before and after) and Hubble drops.
For kea: replication, a forced WAL archive and the blackbox probe. For
cert-manager: dry runs plus an invalid Certificate (the webhook must reject
it), and a throwaway letsencrypt-staging DNS-01 certificate that went Ready
in 84s. For CNPG: dry runs plus a bad cron (the CRD doesn't validate it, so
only the webhook can reject it), 19/19 clusters healthy, and an on-demand
kea-db plugin backup (6s).

Found along the way:
- **Cilium's Gateway proxy enforces the caller's egress policy against the
  route's backend.** Inside the cluster every `*.jupitertech.net` name
  resolves to the Gateway. After #962, Homepage's site monitors on cloud.,
  matrix. and langfuse.jupitertech.net got 403s from the proxy, because
  those backends weren't in its egress list. Fixed by #973. Any namespace
  that calls a public name needs the backend's namespace and pod port.
- **Rollback for a namespace policy:** apply an untracked
  `break-glass-allow-all` CNP (`fromEntities: [all]`, `toEntities: [all]`).
  Argo CD ignores untracked objects, so self-heal leaves it alone, and it
  reopened traffic within 4s in a test. Then revert. Deleting the
  default-deny policy by hand doesn't work, because self-heal recreates it.
  Apps with `prune: false` (cert-manager, cnpg) also need the policies
  deleted by hand after the revert.
- **Testing policies:** use our own `ghcr.io/ionblaster77/patched/nettools`
  image, not netshoot (MS-27). Its `nc` is OpenBSD (no `-e`), so use
  `httpd -f -p PORT -h DIR` as the listener. A stand-in peer without
  the target's labels is itself default-denied. To test API-server-to-webhook
  rules, use the pod proxy (`kubectl get --raw
  /api/v1/namespaces/NS/pods/POD:PORT/proxy/`): any HTTP error means it
  connected, while "dial tcp" means blocked. On a control-plane node, Hubble
  labels the host as kube-apiserver too, so kubelet probes show as
  kube-apiserver.
- **Hubble's flow metric misses some paths.** The cert-manager resolver
  traffic (only during a challenge) and Kea's DHCP (not live yet) never
  appeared, so those rules come from config. Homepage's flows are bursty:
  it calls widgets only while someone has the page open.
- **Probes left without chart values** (fixed since: Grafana's got
  their own ports; the rest on 2026-12-26, by kustomize `patches`, and
  Alloy's sidecar was removed): Alloy's config-reloader, Grafana's
  sc-* sidecars (both try to bind health port 8080, and only the first
  succeeds), cert-manager and argo-workflows controller readiness, and
  Kyverno's reports-controller.

## Jellyfin non-root (2026-12-19)

| App | What changed | Results |
|---|---|---|
| jellyfin | Ran as root (uid 0). Now 1034:100 = NAS DSM user `svc-jellyfin` (Read only on Media; all DSM apps denied), `runAsNonRoot`, no privilege escalation, drop ALL. `/config` (55,903 files, root-owned) chowned once to 1034:100 by a temporary root pod, so no `fsGroup` (MS-13 recipe). Longhorn backup `pre-jellyfin-nonroot-1797602706` taken first. Tested with a throwaway config as 1034: `/health` Healthy, `/data` readable, ffmpeg runs, no permission errors. Root filesystem still writable (MS-13 needs emptyDirs for `/cache` and `/tmp`) | `require-run-as-nonroot`, `disallow-privilege-escalation` |

## Batch 12: unpackerr, music-assistant, exceptions (2026-12-21)

Starting point: Atlas 94.76% (4,813 pass / 266 fail) at 2:14am ACDT. Merged
2:30–3:07am, one at a time with a health check after each.

| Change | What | Results |
|---|---|---|
| unpackerr (#1102) | Read-only root, `/tmp` emptyDir (256Mi). The live pod wrote nothing outside `/data` | 1 |
| music-assistant (#1103) | Default-deny CNP. The pod is `hostNetwork` and the Cilium host firewall is off, so the policy doesn't reach it; it clears MS-10 for the namespace | 1 |
| MS-14 exceptions (#1104, #1108) | `cnpg-instance-api-token`: CNPG instance pods, matched by a controller ownerReference to a `postgresql.cnpg.io` Cluster (pods with only CNPG labels don't match; removed 2026-12-27: operator 1.31.0 sets the field). `api-users-no-chart-setting`: argo-workflows server and controller, the CNPG operator and barman plugin, metrics-server, alloy (removed 2026-12-26: kustomize patches set the field) | ~29 |
| Longhorn (#1105) | MS-03/07/13/14/17 where neither the chart nor a Longhorn setting can change them (6-month expiry, re-check on each Longhorn upgrade; the UI, driver deployer and global manager were fixed 2026-12-26) | ~85 |
| Prometheus, Alertmanager (#1106) | MS-17: the operator renders tag-only images (exception removed 2026-12-26: both pinned) | 2 |

Found along the way:
- **The repo's `.gitignore` has `*token*`.** `exception-api-token.yaml` was
  never committed while its kustomization line was, so #1104 broke the
  kyverno app render (ComparisonError) until #1108 renamed it to
  `exception-api-users.yaml`. CI `manifests` didn't catch the missing
  resource. Check `git ls-files` for every new file.
- Excepted checks become `skip`, which leaves the score's denominator, and
  Atlas records the violation as resolved `fixed`.

## Batch 13: Longhorn requests (2026-12-21)

| Change | What | Results |
|---|---|---|
| CSI components (#1113) | `defaultSettings.systemManagedCSIComponentsResourceLimits`: requests only, no limits (like longhorn-manager), sized from 7-day peaks × ~1.5 | 5 |
| longhorn-global-manager (#1113) | `longhornGlobalManager.resources`: 20m / 112Mi | 1 |
| enable-recurring-jobs hook (#1113) | Requests on every container, read-only root with `HOME=/tmp` on an emptyDir (kubectl's discovery cache), explicit `automountServiceAccountToken: true` | 1 (3 rules) |

Longhorn applied the setting within ~2 minutes: the CSI Deployments one pod
at a time, the csi-plugin DaemonSet one node at a time. All 75 attached
volumes stayed healthy, with no attach or mount errors.

## Batch 14: non-root apps, Harbor read-only, backup sidecar requests (2026-12-21)

| Change | What | Results |
|---|---|---|
| kea-dhcp4 (#1114, #1115) | uid 101, **group 0**, drop ALL, read-only root; emptyDirs for `/tmp` (rendered config) and `/usr/local/var/run/kea` (pid + lock). Port 67 binds unprivileged (the pod's `ip_unprivileged_port_start` is 0; `dhcp-socket-type: udp`) | 4 |
| ollama (#1116) | uid 1000, read-only root; the model PVC moved to `/home/ollama/.ollama` with `HOME=/home/ollama`; `fsGroup: 1000` (`OnRootMismatch`) | 4 |
| homepage (#1117) | node (1000), read-only root; emptyDirs for `/app/.next/cache` and `/tmp` | 4 |
| Harbor (#1118) | Read-only root on core, exporter, jobservice, registry (+ registryctl), nginx, portal via kustomize patches; `/tmp` emptyDir each; `command` starts each binary directly | 6 |
| CNPG backup sidecar (#1118, see below) | `instanceSidecarConfiguration.resources.requests` 10m / 48Mi, no limit, on all 25 ObjectStores. 7-day use ~20–25 MiB, 166 MiB peak during base backups | 19 |

research-worker was skipped (see batch 15).

Found along the way:
- **kea:** the jonasal images install `kea-dhcp4`, `kea-admin`, the hook
  libraries and the schema scripts as `root:root 0750`. #1114 (uid 101,
  group 101) crash-looped its `db-schema` init container with
  "kea-admin: Permission denied"; the old pod kept serving. #1115 runs the
  pod with group 0.
- **Argo CD:** a sync whose Deployment never becomes healthy stays
  "Running: waiting for healthy state" and blocks the next commit, the fix
  or the revert. Unstick it with
  `kubectl -n argocd patch app <app> --type merge -p '{"status":{"operationState":{"phase":"Terminating"}}}'`,
  then auto-sync picks up HEAD.
- **Harbor:** each image's entrypoint runs `install_cert.sh` first, which
  rewrites `/etc/pki/tls/certs/ca-bundle.crt` and copies it into the image
  home: that fails on a read-only root. It only appends internal-TLS and
  custom CAs, and this install has neither (`internalTLS.enabled: false`,
  no `/harbor_cust_cert`), so the commands repeat each entrypoint's final
  `exec` line. **Re-check those lines on Harbor upgrades.** The exporter's
  entrypoint never passed the chart's `args`, so they're dropped. Checked
  before and after with a pull of a new tag through the Docker Hub proxy
  cache and a push, read-back and delete in the `homelab` project.
- **CNPG ObjectStore changes roll the cluster.** After a change to
  `instanceSidecarConfiguration`, CNPG rolls that cluster's pods (replica,
  then switchover) the next time it reconciles it ("Pod rollout required:
  ... plugin-barman-cloud differs in resources"). It doesn't reconcile on
  its own without an event, so the clusters were rolled deliberately in
  groups of 2–3 (patch the ObjectStore, nudge the Cluster with an
  annotation), checking each app, Authentik last. The sidecar runs as a
  native sidecar in `.spec.initContainers`, so check there. Apps reconnected
  by themselves: kea in ~6s, Home Assistant's recorder, Synapse and MAS,
  Forgejo (one failed health check), arr-dashboard (exits and restarts on
  connection loss). All 19 ended healthy with `ContinuousArchiving` True.
- **Process slip:** the ObjectStore edits were uncommitted when the Harbor
  branch was created, so #1118 carried them without its description saying
  so (a comment on the PR records it). Run `git status` before every branch
  switch.

## Batch 15: alloy, argo-workflows-server, research-worker (2026-12-21)

| Change | What | Results |
|---|---|---|
| alloy (#1124) | Read-only root; `storagePath` (`/tmp/alloy`: seed + positions) on an emptyDir | 1 |
| argo-workflows-server (#1125) | `server.securityContext.readOnlyRootFilesystem: true` (the chart default is false; it writes only to `/tmp`, already an emptyDir). The map is replaced, so the chart's other keys are repeated | 1 |
| research-worker (#1126) | Exception `research-worker-sandbox` (expires 2027-06-21): it installs packages with apk at start and on Hermes' request and runs sshd, which need root and a writable root. Contained by its network policy, no token, no secrets. Way out: a pre-built image with non-root sshd | 4 |

After #1124 every alloy pod re-read its node's logs (positions reset on pod
recreation, as before) and Loki rejected the old lines as "entry too far
behind" for about a minute; new lines kept arriving from all six nodes.

Open after batch 15 (Atlas 97.54% at 5:37pm, 123 fails, 48 of them
argo-builds patch Workflows that expire on their own):
- **#1122** pins the CNPG operator (`bootstrap-controller`) and barman
  sidecar images by digest (20 MS-17 results). The Postgres `imageName`s
  were already pinned. Merging rolls every cluster; it waits for the
  Longhorn 1.13.1 upgrade.
- Root: adguard ×2, hermes, home-assistant, music-assistant.
- Read-only root: forgejo, jellyfin, nextcloud + cron, qbittorrent
  (gluetun), Cilium ×4 (manual-sync app), crawl4ai and flaresolverr.
- MS-10 for 9 namespaces (needs a plan per namespace).
- Decisions: MS-24 argocd-server and longhorn-frontend, MS-22
  argo-workflows-server, MS-25 barman certificates, MS-26 the Gateway's
  post-quantum key exchange.

## Batch 16: read-only roots and Cilium (2026-12-21)

Merged 10:42–11:24pm ACDT, one at a time with a check after each.

| Change | What | Results |
|---|---|---|
| jellyfin (#1132) | Read-only root; emptyDirs for `/cache` (2Gi, the image's VOLUME, already lost on restart) and `/tmp` (512Mi, .NET diagnostic pipes). `/cache` is listed before the RAM `/cache/transcodes` | 1 |
| forgejo (#1133) | `readOnlyRootFilesystem` in the chart's `containerSecurityContext` (Forgejo + three init containers). Everything already lives on `/data` and the chart's `/tmp` | 1 |
| nextcloud + cron (#1135) | Read-only root on php-fpm, nginx and cron; one `/tmp` emptyDir per pod (20Gi on disk: PHP sessions and upload temp, nginx pid and body buffers; `PHP_UPLOAD_LIMIT` is 16G). Checked with a test cron run and a 30 MB WebDAV upload | 2 |
| hubble-ui, cilium-operator (#1137, #1138) | Read-only root through chart values. The operator also needs emptyDirs for `/home/gops` (fatal without it) and `/var/run/cilium` (debug shell socket) | 2 |
| cilium agent (#1139) | `initResources` 10m / 96Mi on the four init containers (`config` peaked at 83 MiB) | 1 |

Found along the way:
- **cilium-operator crash-looped on a read-only root** (`open /home/gops/1`)
  and was down ~5 minutes until `kubectl rollout undo`. Running traffic
  doesn't need the operator. The fix was tested by patching the live
  Deployment (the app is manual-sync, so Argo leaves it alone) before it
  went into git.
- **Syncing the Cilium app by resource:** the argocd CLI's `--core` mode
  needs the kubeconfig namespace set to argocd, so the syncs were started
  with an `operation` patch on the Application listing `resources` (repeat
  the app's syncOptions).
- **Agent template changes, paired with Envoy:** set both DaemonSets to
  `OnDelete` live, apply the template change with `kubectl patch` (an Argo
  sync would also restore `RollingUpdate` and start rolling at once), delete
  each node's cilium then cilium-envoy pod (talos4 first, control planes
  last), then sync both DaemonSets from git, which only restores the
  strategy. ~1.5 minutes per node, 0 etcd leader changes.
- **Not fixable through values:** the agent rewrites `/usr/sbin/iptables*`,
  BPF headers under `/var/lib/cilium/bpf` and `/root/.config/gops` at start
  (upstream doesn't support a read-only agent), and the Envoy template has
  no `readOnlyRootFilesystem` setting. Both need an exception.
- **qbittorrent's gluetun** adds `nonrootuser` to `/etc/passwd` and rewrites
  `/etc/resolv.conf` (mounted read-only when the root is read-only) at
  start, so it can't simply go read-only. `exception-gluetun.yaml`
  deliberately leaves MS-13 out; extending it is the owner's call.

## Batch 17: exceptions, music-assistant, adguard (2026-12-21/22)

| Change | What | Results |
|---|---|---|
| Exceptions (#1151) | `gluetun-vpn` gains MS-13 (gluetun appends to `/etc/passwd` and rewrites `/etc/resolv.conf` at start). New `cilium-writable-root` (MS-13, agent and Envoy; exact DaemonSet name or Pod owner, so the read-only operator and hubble-ui aren't covered) | 3 |
| music-assistant (#1152) | Read-only root, `/tmp` emptyDir. Root is excepted: AirPlay 2's PTP daemon binds UDP 319/320 in talos4's host network, where `ip_unprivileged_port_start` is 1024, and NET_BIND_SERVICE only works for root. The alternative, lowering that sysctl node-wide, wasn't chosen | 2 |
| adguard replica, primary (#1153, #1154) | uid/gid/fsGroup 65534, read-only root, drop ALL; `/tmp` and `/adguard-bin` emptyDirs. Replica first, primary 11 minutes later | 8 |
| home-assistant (#1157) | Started directly (`python3 -m homeassistant --config /config`) instead of via s6-overlay's `/init`; uid/gid 1000, `fsGroup` 0 → 1000, read-only root, `HOME=/tmp` on a `/tmp` emptyDir. Tested on a Longhorn clone with the recorder on throwaway SQLite. Live: recorder run opened in Postgres, go2rtc up. Custom/HACS integrations can no longer pip-install at runtime | 4 |
| hermes (#1178) | uid/gid 10000, read-only root, drop ALL for every container; `fix-perms` removed; two new init containers. Tested on Longhorn clones. Live: Matrix, the 4 MCP servers, an LLM call and SSH to research-worker all work | 5 |

Found along the way:
- **AdGuardHome carries file capabilities** (NET_BIND_SERVICE, NET_RAW).
  Under `allowPrivilegeEscalation: false` (no_new_privs) the kernel can't
  grant them, so exec fails with "operation not permitted". An init
  container copies the binary into an emptyDir (`cp` drops the xattr) and
  the container runs the copy. Port 53 binds unprivileged in the pod
  network, and DHCP is off. AdGuard logs one `permcheck: cannot change
  permissions` error at start, which is harmless.
- **adguard test method:** a throwaway pod on a Longhorn clone
  (`dataSource`) of `adguard-replica-config`, compared query by query with
  the live replica (UDP and TCP, a blocked ad domain, the local rewrites),
  then an API write and a restart to prove persistence. The clients ran in
  the adguard namespace: the `default` namespace has no DNS egress to pod
  IPs. After each merge, the checks covered both pods and 10.77.20.53, the
  DNS-rewrites hook Job and the next adguard-sync run.
- **Home Assistant behind the Gateway answers 400** ("request from a
  reverse proxy ... HTTP integration is not set-up for reverse proxies"),
  already before #1157 (7 times on 2026-12-21), although
  configuration.yaml sets `use_x_forwarded_for` and `trusted_proxies`.
  The instance has also never been onboarded (no owner account). Separate
  follow-up.
- **hermes non-root (#1178)** runs as uid 10000, the agent image's baked
  `hermes` user, because its scripts refuse any other non-root UID.
  - No `fsGroup`: Hermes keeps its home at 0700, which `OnRootMismatch`
    never accepts, so each start would re-walk the volume and make `.env`
    group-readable. Both PVCs were chowned once instead, by a one-off root
    pod on the new pod's node while its init containers retried.
  - Non-root `tar`/`cp -a` can't change the mode or times of an emptyDir's
    root-owned mount point, so copies list the entries instead of `.`.
  - The image's stage2 hook calls `s6-setuidgid` directly for three steps,
    which fails when already non-root. The `agent-preflight` init container
    runs them; compare it with the hook on image upgrades.
  - The test also caught the web UI's liveness probe killing a slow venv
    build after 210 s, so it now has a startup probe.
  - Rollback: revert, and chown the uv cache back to 1000 (or clear it).

## Needs a design decision or more work

### MS-24: LoadBalancer NodePorts (all 10 LAN Services; 8 done)

Every LoadBalancer Service also has a NodePort open on **every node IP**
(e.g. the Longhorn UI on `<any node>:31042`). Cilium serves the LB IPs
without them.
- **Fix:** `allocateLoadBalancerNodePorts: false`, then clear the existing
  `nodePort` values. Kubernetes doesn't free ports already allocated when the
  flag flips, and Argo CD doesn't own those fields, so it is a one-off
  `kubectl patch` per Service (remove `spec.ports[*].nodePort`) after the
  flag syncs.
- **First:** check nothing uses a node IP + port. Traffic data can't show it:
  Cilium translates a NodePort request to the backend before Hubble or its
  conntrack table records it (tested 2026-12-13: a request to
  `talos1:31504` got an answer but left no trace under 31504). Check
  configuration instead: the repo, ConfigMaps, blackbox Probes, Homepage,
  the cloudflared config and the MikroTik NAT rules (read-only API).
- **Removing the old ports**, after the flag has synced (repeat the `remove`
  for each port index):
  `kubectl -n <ns> patch svc <name> --type=json -p '[{"op":"remove","path":"/spec/ports/0/nodePort"}]'`.
  The LB IP stays and keeps answering (tested on a throwaway Service). A
  revert re-allocates *new* random ports, not the old numbers.
- **Status 2026-12-13:**
  - **Done** for authentik-ldap, authentik-radius, home-assistant-lan,
    log-receiver and forgejo-ssh (#931, flag synced and NodePorts removed
    at 10:15Z; forgejo through a kustomize patch, since the chart has no
    value). Nothing outside the cluster referenced their NodePorts. The
    LDAP and RADIUS Services still have no backends: their outposts don't
    exist yet (authentik README).
  - **Done** for adguard-dns and kea-dhcp4 (#941, NodePorts removed at
    13:43Z, adguard first). The router's own DNS and every DHCP network
    point at the LB IP 10.77.20.53, not a node port (read-only RouterOS
    API), and Kea isn't the LAN's DHCP server yet. DNS kept answering over
    UDP and TCP, from the LAN and from pods. The router learns .53 from the
    two nodes running AdGuard (`externalTrafficPolicy: Local`) and .63 from
    all six.
  - **Done** for the gateway (#942, 14:06Z). It has its own GatewayClass
    `cilium-homelab` (same Cilium controller), whose CiliumGatewayClassConfig
    sets `allocateLoadBalancerNodePorts: false`. The Cilium chart's `cilium`
    class has no parametersRef and no value for one, and that app syncs by
    hand. The Cilium operator dropped the old NodePorts itself, with no
    manual patch. The exposure note and the LB IP pin sit in
    `spec.infrastructure.annotations`, the only annotations this Cilium
    version copies to the Service; the Service's old IP annotation was a
    leftover from an older Cilium. Requests every 0.5s during the switch:
    LAN 438/438 and tunnel 397/397 OK, and the IP stayed 10.77.20.60.
    Nothing used the NodePorts (repo, ConfigMaps, Probes, Homepage, the
    tunnel, router NAT; Cluster health moved its checks to the LB IP).
  - Needs a decision: argocd-server and longhorn-frontend. Neither chart
    has the setting, and both also need a `homelab/exposure` note. The
    options are a separate LAN LoadBalancer Service on the same IP (with
    the chart Service as ClusterIP), or no LAN IP at all (both already
    have HTTPRoutes).

### MS-24: argocd-server and longhorn-frontend on LAN IPs

**Decided 2026-12-22.** Longhorn: Authentik login on the hostname, and
10.77.20.51 becomes a password-protected emergency page. Argo CD (has its own
login) keeps 10.77.20.50, without node ports. The background:

Both admin UIs have their own LoadBalancer IP (10.77.20.50, .51) next to the
Gateway, and the Longhorn UI has **no authentication of its own**.
- **Decision:** route both through the Gateway behind Authentik (forward auth)
  and drop the LB Services, or keep them and write the `homelab/exposure`
  reason down.
- Argo CD syncs by hand (see its app.yaml), so its change is a deliberate sync.

### MS-17: images pinned by digest (56 left, chart images)

- **Plain manifests:** Renovate `pinDigests: true` adds `@sha256:` to every
  image it manages and keeps it current. Decision: the PR volume (one per
  image, then digest bumps) and whether to automerge digest-only updates.
- **Chart-default images** (Longhorn, Harbor, cert-manager, CNPG, Argo, ...):
  only fixable where the chart exposes an image digest value; the rest need a
  reviewed exception or Renovate's helm-values manager.

### MS-13: read-only root filesystem (72 workloads)

Per app: find every path it writes to and mount an `emptyDir` (or its PVC)
there. Not a bulk change.
- **linuxserver.io images** (sonarr, radarr, prowlarr, bazarr, nzbget,
  qbittorrent, adguard-sync) can run non-root with a read-only root.
  Recipe, first used for prowlarr (#937):
  - pod `runAsUser`/`runAsGroup` set to the owner of the config volume;
    container drops ALL, no privilege escalation, `readOnlyRootFilesystem`.
    **No `fsGroup` when that user already owns every file**: even with
    `fsGroupChangePolicy: OnRootMismatch`, the kubelet walks the volume
    once unless its root is already group-writable and setgid (prowlarr's
    `/config` went from 755 to 2775);
  - emptyDirs for `/run` (Memory; s6 uses about 400K) and `/tmp`;
  - **an init container** (same image, same uid) running `mkdir -p /x/run`
    on the `/run` volume, which the main container mounts with
    `subPath: run`. The image only enters its non-root mode when `/run` is
    owned by a non-root user (`/docker-mods`: `stat /run -c %u`), and an
    emptyDir is always root-owned. Without it, s6 loops on
    `s6-applyuidgid: unable to set supplementary group list` and the app
    never starts. (`LSIO_NON_ROOT_USER=1` also works, but it's internal.)
  - `PUID`/`PGID` do nothing in this mode; drop them.

  **Done for all seven** (batch 9). radarr, sonarr, bazarr, nzbget and
  qbittorrent run as 1032:100 (the media share's owner, which already owned
  every file on their config volumes) and write to `/data` (NFS, 777).
  adguard-sync runs as 1000:1000 (no volume; read-only Secret config).
  qbittorrent sets it per container, since its gluetun sidecar stays root.
- **Charts** (Longhorn 12, Harbor 7, nextcloud 3, ...): chart values where
  offered, exceptions otherwise.
- Easiest first: the MCP/AI tool pods and exporters, which already run as
  non-root with a fixed config.

### MS-16: registries Harbor doesn't mirror

| Image | Registry | Fix |
|---|---|---|
| Forgejo (3 containers) | `code.forgejo.org` | Harbor proxy project + Talos `RegistryMirrorConfig` (talos/*.yaml, all nodes; no reboot) |
| Element Web, Synapse, MAS | `oci.element.io` | **Done** in batch 10 (#957): the same builds from `ghcr.io/element-hq/*` (identical digests) |

### MS-10: namespace default-deny network policy (21 namespaces)

homepage, cnpg-system, adguard, media, argocd, music-assistant,
longhorn-system, vpa, kea, networking, monitoring, descheduler, logging,
cert-manager, authentik, plus kube-system. The four pod-less
namespaces (default, kube-public, kube-node-lease, cilium-secrets) got a
plain default deny on 2026-12-13 (kube-system app,
`networkpolicy-empty-namespaces.yaml`), and pgadmin its own in batch 8
(#934): 16 left.
vpa and descheduler followed in batch 7 (#911), and batch 10 did homepage,
kea, cert-manager and cnpg-system: 10 left (adguard, argocd, authentik,
kube-system, logging, longhorn-system, media, monitoring, music-assistant,
networking).
- Each needs a CiliumNetworkPolicy allowing exactly what Hubble shows the
  namespace using, then the namespace-wide deny. Build each from a week of
  `hubble observe --namespace <ns>`, the way the existing namespaces were done.
- Start with the simplest (homepage, music-assistant); leave
  kube-system, longhorn-system and the networking namespace for last.

### MS-11: system namespaces

**Done 2026-12-13.** Namespace manifests with
`Prune=false,Delete=false` in the kube-system app
(`kubernetes/platform/system/kube-system/namespaces-system.yaml`), applied
with Server-Side Apply so Argo CD owns only the label. kube-system
`privileged`; default, kube-public, kube-node-lease `restricted` (no pods;
server dry-run clean). cilium-secrets, whose Namespace the Cilium chart
creates, gets `restricted` from the chart's `secretsNamespaceLabels` (#935);
after a values change only that Namespace needs syncing.

### MS-14 / MS-15: chart-managed workloads

Set through chart values where the chart offers them, a reviewed exception
otherwise. `true` for the API users, `false` for the rest:
- **Call the API (`true`), still to do:** Longhorn (manager, CSI,
  backups; built by longhorn-manager), authentik-worker (outpost management). Done 2026-12-26 by
  kustomize patches (no chart value): argo-workflows (server, controller),
  cnpg operator, barman-cloud plugin, metrics-server, alloy. Done in batch 3: cert-manager (3), snapshot-controller,
  vpa recommender, descheduler.
- **Don't (`false` + own ServiceAccount):** Harbor (7). Done: longhorn-ui
  (2026-12-26),
  authentik-server and pgadmin (batch 7), forgejo and nextcloud + cron
  (batch 8).

## Exceptions: applied 2026-11-29

10 `PolicyException`s in
[`kubernetes/platform/security/kyverno/exceptions/`](../../kubernetes/platform/security/kyverno/exceptions/README.md)
cover 133 workload results that are by design: Cilium, the Longhorn data
plane, alloy, node-exporter, music-assistant's hostNetwork, gluetun's
NET_ADMIN (and, since batch 9, the root it needs to use it), Longhorn's
support-bundle binding (removed 2026-12-26), Argo CD and Longhorn wildcard roles, and the
operators that read Secrets. Each has a reason and expires 2027-11-29,
except Longhorn UI/global-manager/driver-deployer (fixed 2026-12-26 by
kustomize patches, exception removed).

Reduced from 24 to 19 on 2026-12-26: explicit API tokens, Longhorn's
non-disk pods and support-bundle binding, hubble-ui's probes and Music
Assistant (non-root, pod network) were fixed and their exceptions removed. Alloy (non-root now), Trivy (no global Secret
access), gluetun and cilium-operator (only while hardened) were narrowed.
Down to 18 on 2026-12-27: CNPG 1.31.0 sets the token field on its own pods.
The table in the exceptions README is the current list.

Still to fix rather than except: MS-22 for Grafana's sidecar, Loki, alloy,
kube-state-metrics and argo-workflows-server (they need named Secrets, one
namespace, or metadata only; kube-state-metrics could drop `secrets` from
`--resources`).

## Bigger, already planned elsewhere

- **MS-08 Pod Security restricted:** 53 workloads, mostly runAsNonRoot,
  seccomp and capabilities. The linuxserver.io images don't need a new image
  family after all: they run non-root with the recipe under MS-13.
- **MS-03 requests / MS-07 probes:** the sizing method and backfill order in
  manifest-standards.md.
