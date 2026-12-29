# kube-system

The `kube-system` namespace belongs to Talos (control-plane static pods,
bootstrap RBAC and so on). This app manages three things:

1. **CoreDNS, all of it** (DaemonSet, `kube-dns` Service, RBAC and the
   Corefile): DNS for every pod. Talos's copy is disabled
   (`cluster.coreDNS.disabled: true` in `talos/*.yaml`) since 2026-11-22.
2. **node-uncordon**: puts each node back into service after it boots.
3. **The built-in namespaces' policy labels** (since 2026-12-13): the Pod
   Security label on `kube-system` (privileged), `default`, `kube-public`
   and `kube-node-lease` (restricted), and a default-deny network policy in
   the namespaces with no pods (those three plus `cilium-secrets`). Only the
   labels are Argo CD's; the namespaces are never pruned or deleted.

| | |
|---|---|
| **URL** | None |
| **Images** | `ghcr.io/ionblaster77/patched/coredns`, `ghcr.io/ionblaster77/patched/kubectl` (init), `registry.k8s.io/pause` (node-uncordon) |
| **Namespace** | `kube-system` (exists already; `CreateNamespace=false`) |
| **Storage** | None |
| **Depends on** | AdGuard (primary DNS upstream), the router 10.77.20.1 (fallback) |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application for this folder. Server-Side Apply |
| `kustomization.yaml` | Lists the manifests below |
| `configmap-coredns.yaml` | The Corefile: cluster names first, everything else forwarded to AdGuard (10.77.20.53), falling back to the router |
| `daemonset-coredns.yaml` | CoreDNS itself: a DaemonSet, one pod per node (was a 2-replica Deployment until 2026-12-09), our patched copy (`supply-chain/coredns.patch.yaml`) |
| `service-kube-dns.yaml` | The cluster DNS Service, pinned to 10.96.0.10 (every pod's resolver); node-local (`internalTrafficPolicy: Local`) |
| `daemonset-coredns-canary.yaml` | **Temporary** (since 2026-12-30): the newest patched CoreDNS, the only one on talos4. The normal DaemonSet excludes talos4 and is `OnDelete` meanwhile |
| `rbac-coredns.yaml` | CoreDNS's ServiceAccount plus read-only list/watch on Services, EndpointSlices, Pods, Namespaces |
| `serviceaccount-`, `clusterrole-`, `clusterrolebinding-node-uncordon.yaml` | Permission to `get` and `patch` nodes, nothing else |
| `daemonset-node-uncordon.yaml` | One pod per node; its init container runs `kubectl uncordon <its node>`, then a tiny pause container keeps the pod present |
| `namespaces-system.yaml` | `kube-system`, `default`, `kube-public`, `kube-node-lease`: PSA `enforce` label only (MS-11), `Prune=false,Delete=false` |
| `networkpolicy-empty-namespaces.yaml` | Default-deny CiliumNetworkPolicy in `default`, `kube-public`, `kube-node-lease`, `cilium-secrets` (MS-10). None of them runs a pod |

## Why node-uncordon exists

A graceful Talos shutdown (e.g. from a UPS or a planned power-off) cordons
the node, and nothing uncordons it on the way back up, so pods would never be
scheduled there again. Because node-uncordon is a DaemonSet, its pod restarts
on every boot, and its init container uncordons that node as it starts.
It tolerates every taint so it runs everywhere, at `system-node-critical`.
It runs as uid 65532 with a read-only root and no capabilities; kubectl's
discovery cache goes to `HOME=/tmp`, an emptyDir. The pause container has no
port and no shell, so it can't have a probe (MS-07 stays failing on it).

## Gotchas

- **Argo CD owns all of CoreDNS; Talos's copy is off.** Before 2026-11-22 Talos
  owned the Deployment and only the ConfigMap was here. Talos 1.13's
  `talosctl upgrade-k8s` re-applies every bootstrap manifest with server-side
  apply and would have reset the Corefile to stock on each Kubernetes upgrade,
  so ownership moved here. Consequences: CoreDNS versions come as Renovate PRs,
  not with Kubernetes upgrades; and never re-enable `cluster.coreDNS` in Talos
  without removing these files first, or the two will fight.
- **CoreDNS runs on every node, on purpose.** On 2026-12-08 both replicas of
  the old 2-replica Deployment were on nodes that got powered off, and the one
  surviving node had no cluster DNS (so alerts couldn't reach Matrix). It
  tolerates every taint and rolls out surge-first (maxSurge 1, maxUnavailable
  0), so a node is never without a ready CoreDNS. Don't add a nodeSelector or
  narrow its tolerations: the `kube-dns` Service is `internalTrafficPolicy:
  Local`, so a node without a ready CoreDNS has no DNS at all.
- **Any change to the node-uncordon DaemonSet uncordons every node.** The
  rollout restarts each pod, and each init container runs again. Don't merge
  one while a node is cordoned on purpose (maintenance, a drain in progress).
- **Never change the `kube-dns` clusterIP.** Every pod resolves through
  10.96.0.10; the field is immutable and a new IP breaks DNS cluster-wide.
- **`policy sequential` is essential.** Without it, CoreDNS load-balances
  between AdGuard and the router at random, and every query that hits the
  router gets NXDOMAIN for `*.jupitertech.net`.
- **Upstreams are IPs, not names:** CoreDNS can't resolve its own upstream.
- **Changes apply in ~45s** through CoreDNS's `reload` plugin; no restart.
- **Nodes themselves don't use this.** Talos nodes resolve via the router
  directly (`talos/*.yaml`), so a broken CoreDNS doesn't stop nodes booting.
- **A bad Corefile breaks DNS for every pod.** Test changes carefully, and
  watch `coredns_dns_responses_total{rcode="SERVFAIL"}` afterwards.
