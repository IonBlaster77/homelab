# Kyverno policy exceptions

**Status:** reviewed and applied 2026-11-29. Extended 2026-12-13: the
Longhorn instance managers and weekly backup (missed in the first pass),
node-exporter's host port, and the Talos control-plane static pods.

Accepted, by-design gaps against the Kyverno policies, written down so they
stop showing as open violations. Each one names the exact policies and
workloads it covers, why, and when it expires (MS-12: `homelab/reason`,
`homelab/expires` within 12 months; `spec.expiresAt` makes Kyverno itself
stop honouring it on that date).

- **Format:** `policies.kyverno.io/v1beta1` `PolicyException`, because every
  policy here is a CEL `ValidatingPolicy`. (The `kyverno.io/v2` example in
  manifest-standards.md is for the older ClusterPolicy kind and doesn't apply.)
- **Where:** namespace `kyverno` only. Kyverno ignores exceptions anywhere else.
- **Matching:** `matchConditions` on namespace plus the workload name or name
  prefix, so the same exception covers the controller, its ReplicaSets/Jobs
  and its Pods (`csi-attacher`, `csi-attacher-6f9…`, `csi-attacher-6f9…-x2k`).
- **Tested:** server dry-run accepts all 10; the Kyverno CLI on live objects
  skips the excepted ones and still fails look-alikes (CoreDNS for
  run-as-non-root, Grafana's ClusterRole for MS-22). 2026-12-13 additions:
  `kyverno apply --cluster -n <ns> -e ...` before/after on longhorn-system,
  kube-system and monitoring changed only the intended pods (42 + 33 + 6
  pod results Fail -> Skip); a non-mirror `kube-scheduler-fake` and a
  privileged `instance-manager-*` outside longhorn-system still fail.
- **Only in Kyverno.** Nothing about exceptions is stored in Atlas. Kyverno
  writes an excepted check as `skip` (with `properties.exceptions` naming the
  exception), and the Atlas collector ignores `skip` results, so the check
  drops out of the compliance score's pass/fail total. Atlas has no
  "excepted" outcome yet: an open violation that becomes excepted is
  recorded as resolved with resolution **`fixed`**, so it shows up in the
  Homepage "fixed this week" count.

## What's covered (215 workload results: 133 at the 2026-11-29 review, +82 on 2026-12-13)

| File | Exception | Workloads | Policies | Results | Expires |
|---|---|---|---|---|---|
| `exception-cilium.yaml` | cilium-privileged | cilium, cilium-envoy, cilium-operator | 14 Pod Security rules | 30 | 2027-11-29 |
| `exception-longhorn-data-plane.yaml` | longhorn-data-plane | longhorn-manager, CSI plugin, engine image, 4 CSI sidecars, daily/hourly/weekly backup, instance managers (one per node) | 8 Pod Security rules | 106 | 2027-11-29 |
| `exception-longhorn-unconfigurable.yaml` | longhorn-unconfigurable | longhorn-ui, global-manager, driver-deployer | 5 restricted rules | 13 | **2027-05-29** |
| `exception-alloy.yaml` | alloy-node-logs | alloy | 6 rules (host path, root) | 6 | 2027-11-29 |
| `exception-node-exporter.yaml` | node-exporter-host | node-exporter | host namespaces, host path, host ports, volume types | 4 | 2027-11-29 |
| `exception-talos-control-plane.yaml` | talos-control-plane | kube-apiserver, kube-controller-manager, kube-scheduler mirror pods on talos1-3 | host namespaces, host path, host probes, volume types | 33 | 2027-12-13 |
| `exception-music-assistant.yaml` | music-assistant-hostnetwork | music-assistant | host namespaces only | 1 | 2027-11-29 |
| `exception-gluetun.yaml` | gluetun-vpn | qbittorrent (gluetun) | capabilities, host path, volume types | 4 | 2027-11-29 |
| `exception-rbac.yaml` | longhorn-support-bundle-admin | ClusterRoleBinding longhorn-support-bundle | MS-19 | 1 | 2027-11-29 |
| | rbac-wildcards-by-design | argocd-application-controller, argocd-server, longhorn-role, Role longhorn | MS-20 | 4 | 2027-11-29 |
| | operators-read-secrets | cert-manager ×6, CNPG, Barman Cloud, cilium-operator, trivy-operator, Prometheus operator, longhorn-role, longhorn-csi-secret-role | MS-22 | 13 | 2027-11-29 |

## Decisions to check

1. **Longhorn UI, global-manager, driver-deployer** aren't privileged; they
   only miss restricted settings (non-root, seccomp, drop capabilities)
   because the Longhorn chart has no securityContext values and Longhorn is a
   Helm source (no kustomize patch step). Excepted with a 6-month expiry.
   The alternative is moving Longhorn to a kustomize `helmCharts` source so
   those pods can be patched.
2. **gluetun** is excepted per workload, so the qbittorrent container is
   also covered for the same four rules (it doesn't need them today).
3. **music-assistant and gluetun** are excepted only for what their design
   needs. Their run-as-root results stay open as fixes.
4. **Longhorn instance managers** are excepted for the 8 Pod Security rules
   only. Their MS-03 (requests), MS-13 (read-only root), MS-14 (token mount)
   and MS-17 (digest) results stay open: longhorn-manager builds these pods
   itself, so those need a Longhorn setting or a separate decision.
5. **Talos control plane** matches mirror pods only (the
   `kubernetes.io/config.mirror` annotation), so an ordinary pod named like
   one is still checked.

## Deliberately not excepted (fix instead)

- MS-22: Grafana's sidecar, Loki, alloy, kube-state-metrics and
  argo-workflows-server read every Secret but need far less (named Secrets,
  one namespace, or metadata only).
- node-uncordon, CoreDNS, snapshot-controller: fixable Pod Security gaps.
- The 10 LoadBalancer NodePorts (MS-24), and network policies (MS-10).

