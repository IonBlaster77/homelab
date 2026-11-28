# Policy remediation backlog (Kyverno MS-xx)

**Status:** batch 1 done 2026-11-29 (below). Everything else is listed here
with what it needs, so it can be picked up one item at a time. The rules are
in [`manifest-standards.md`](manifest-standards.md) and
[`kubernetes/platform/security/kyverno/README.md`](../../kubernetes/platform/security/kyverno/README.md).
All policies are still Audit: nothing here blocks anything yet.

Numbers are workloads (Deployments, StatefulSets, DaemonSets, CronJobs) from
the PolicyReports on 2026-11-29, not report rows: the Compliance tile counts
ReplicaSets and Pods too, so its numbers are higher.

## Batch 1: done (low risk, no design change)

| Rule | What changed | Risk taken |
|---|---|---|
| MS-14 token mount | 33 workloads set `automountServiceAccountToken: false`. Each one ran on a ServiceAccount with **no RBAC at all** (or an empty Role), so the token could do nothing. 4 real API users (atlas-collector, infra-mcp, node-uncordon, coredns) set `true`: what they already had | Pod restarts only. The 6 AI tool pods (hermes, crawl4ai, playwright-mcp, research-worker, searxng, searxng-mcp) already had `false` on their ServiceAccount; the pod field now says so too |
| MS-15 own ServiceAccount | 34 workloads moved off `default` to a `serviceaccount-<app>.yaml` of their own, no RBAC, no token. No `default` ServiceAccount had pull secrets or bindings, so nothing they relied on moved | Pod restarts only |
| MS-11 PSA label | `enforce` label on authentik, cloudflared, kea, pgadmin, streamystats (namespace.yaml) and cert-manager, cnpg-system, homepage (`managedNamespaceMetadata`). Each level is the strictest that every pod already meets, checked with `kubectl label --dry-run=server` (the apiserver lists any pod that would fail). `warn: restricted` added to show what is left | None for running pods (PSA never evicts). A *new* pod below the level would be refused, which is the point |
| MS-24 exposure | `homelab/exposure` reason on all 10 LAN-facing Services except argocd-server and longhorn-frontend (below) | None (an annotation) |
| MS-16 registries | Trivy operator, Trivy server and the patch-image workflow's Trivy steps: `mirror.gcr.io` → `docker.io` (Harbor-mirrored). `mirror.gcr.io` is Google's copy of Docker Hub: both return the same digest (`trivy:0.76.2` sha256:8f6bb947…, `trivy-operator:0.36.1` sha256:05191a51…). The workflow steps are also pinned by digest (MS-17) | Pod restarts; same bytes |

## Ready, but needs a quiet window

Same edit as batch 1, held back because these restart LAN-critical services
with `strategy: Recreate`, so each restart is a short outage.

| Workload | Change | Why wait |
|---|---|---|
| `adguard-primary`, `adguard-replica` | MS-14 `false` + MS-15 own ServiceAccount (no RBAC today) | Both are `Recreate` and would restart together in one sync: LAN DNS down for ~30 s. Do them in two commits, replica first, checking DNS between |
| `kea-dhcp4` | Same | DHCP blip; leases renew, but do it outside busy hours |

## Needs a design decision or more work

### MS-24: LoadBalancer NodePorts (all 10 LAN Services)

Every LoadBalancer Service also has a NodePort open on **every node IP**
(e.g. the Longhorn UI on `<any node>:31042`). Cilium serves the LB IPs
without them.
- **Fix:** `allocateLoadBalancerNodePorts: false`, then clear the existing
  `nodePort` values. Kubernetes doesn't free ports already allocated when the
  flag flips, and Argo CD doesn't own those fields, so it is a one-off
  `kubectl patch` per Service (remove `spec.ports[*].nodePort`) after the
  flag syncs.
- **First:** check nothing uses a node IP + port. Hubble, over a week:
  `hubble observe --to-port <nodePort> --since 168h` for each port in
  `kubectl get svc -A -o wide | grep LoadBalancer`.

### MS-24: argocd-server and longhorn-frontend on LAN IPs

Both admin UIs have their own LoadBalancer IP (10.77.20.50, .51) next to the
Gateway, and the Longhorn UI has **no authentication of its own**.
- **Decision:** route both through the Gateway behind Authentik (forward auth)
  and drop the LB Services, or keep them and write the `homelab/exposure`
  reason down.
- Argo CD syncs by hand (see its app.yaml), so its change is a deliberate sync.

### MS-17: images pinned by digest (90 workloads)

- **Plain manifests:** Renovate `pinDigests: true` adds `@sha256:` to every
  image it manages and keeps it current. Decision: the PR volume (one per
  image, then digest bumps) and whether to automerge digest-only updates.
- **Chart-default images** (Longhorn, Harbor, cert-manager, CNPG, Argo, ...):
  only fixable where the chart exposes an image digest value; the rest need a
  reviewed exception or Renovate's helm-values manager.

### MS-13: read-only root filesystem (72 workloads)

Per app: find every path it writes to and mount an `emptyDir` (or its PVC)
there. Not a bulk change.
- **linuxserver.io images** (all of media: sonarr, radarr, prowlarr, bazarr,
  jellyfin, qbittorrent, nzbget, ...) use s6-overlay, which writes to `/run`
  and more at start. Some LSIO images support read-only with a tmpfs `/run`;
  test one (prowlarr is the smallest) before planning the rest.
- **Charts** (Longhorn 12, Harbor 7, nextcloud 3, ...): chart values where
  offered, exceptions otherwise.
- Easiest first: the MCP/AI tool pods and exporters, which already run as
  non-root with a fixed config.

### MS-16: registries Harbor doesn't mirror

| Image | Registry | Fix |
|---|---|---|
| Forgejo (3 containers) | `code.forgejo.org` | Harbor proxy project + Talos `RegistryMirrorConfig` (talos/*.yaml, all nodes; no reboot) |
| Element Web, Synapse, MAS | `oci.element.io` | Same, or switch to the upstream `ghcr.io/element-hq/*` images after checking they are the same builds the matrix-stack chart expects |
| argocd-redis | `ecr-public.aws.com` (chart default) | `public.ecr.aws` is mirrored; set it in the Argo CD chart values (manual sync) |

### MS-10: namespace default-deny network policy (21 namespaces)

homepage, cnpg-system, adguard, media, argocd, music-assistant,
longhorn-system, vpa, kea, networking, monitoring, descheduler, logging,
cert-manager, authentik, pgadmin, plus the system namespaces (default,
kube-system, kube-public, kube-node-lease, cilium-secrets).
- Each needs a CiliumNetworkPolicy allowing exactly what Hubble shows the
  namespace using, then the namespace-wide deny. Build each from a week of
  `hubble observe --namespace <ns>`, the way the existing namespaces were done.
- Start with the simplest (vpa, descheduler, pgadmin, homepage); leave
  kube-system, longhorn-system and the networking namespace for last.

### MS-11: system namespaces

kube-system (needs `privileged`), default, kube-public, kube-node-lease
(`restricted`, no pods) and cilium-secrets (Cilium chart). Not in git today;
managing kube-system's Namespace object from Argo CD risks a prune deleting it.
Decision: label them in the Talos machine config / once by hand, or add
Namespace manifests with `Prune=false,Delete=false`.
argocd (`restricted` passes the dry run) waits for a deliberate Argo CD sync.

### MS-14 / MS-15: chart-managed workloads

Set through chart values where the chart offers them, a reviewed exception
otherwise. `true` for the API users, `false` for the rest:
- **Call the API (`true`):** argo-workflows (server, controller),
  cert-manager (3), cnpg operator, barman-cloud plugin, metrics-server,
  snapshot-controller, vpa recommender, alloy, descheduler, Longhorn (manager,
  CSI, driver, backups), authentik-worker (outpost management).
- **Don't (`false` + own ServiceAccount):** authentik-server, longhorn-ui,
  forgejo, nextcloud (+ cron), Harbor (7), pgadmin.

## Exceptions to write (MS-12 format: reason + expiry)

These are expected and correct today; the exception records why.

| Rule | Object | Reason to record |
|---|---|---|
| MS-19 | `longhorn-support-bundle` → cluster-admin | Created by Longhorn for support-bundle collection. Check whether it is left over from a past bundle; delete it if so |
| MS-20 | `argocd-application-controller`, `argocd-server` | Argo CD manages every resource kind by design |
| MS-20 | `longhorn-role`, Role `longhorn` | Longhorn chart; wildcard verbs on its own resource types |
| MS-22 | cert-manager (6 roles), cnpg, barman-cloud, cilium-operator, trivy-operator, kube-prometheus-operator | Operators that create or read Secrets in every namespace |
| MS-22 | grafana, loki, alloy, kube-state-metrics, argo-workflows-server, longhorn (2) | Worth a closer look: Grafana's sidecar and Loki only need named Secrets or one namespace; kube-state-metrics only needs `list` for metadata (consider `--resources` without secrets) |
| MS-08 | Longhorn, Cilium, node-exporter, alloy, music-assistant (hostNetwork), gluetun (`NET_ADMIN`) | Privileged by design (already listed in manifest-standards.md) |

## Bigger, already planned elsewhere

- **MS-08 Pod Security restricted:** 53 workloads, mostly runAsNonRoot,
  seccomp and capabilities. The linuxserver.io images start as root and drop
  to `PUID`, so they need a decision (switch image family, or keep them on
  `baseline` with an exception).
- **MS-03 requests / MS-07 probes:** the sizing method and backfill order in
  manifest-standards.md.
