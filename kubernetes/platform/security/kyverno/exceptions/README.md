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

## What's covered (223 workload results: 133 at the 2026-11-29 review, +82 on 2026-12-13, +8 on 2026-12-15)

| File | Exception | Workloads | Policies | Results | Expires |
|---|---|---|---|---|---|
| `exception-cilium.yaml` | cilium-privileged | cilium, cilium-envoy, cilium-operator | 14 Pod Security rules | 30 | 2027-11-29 |
| | cilium-writable-root | cilium, cilium-envoy | MS-13 | 2 | 2027-06-21 |
| `exception-longhorn-data-plane.yaml` | longhorn-data-plane | longhorn-manager, CSI plugin, engine image, 4 CSI sidecars, daily/hourly/weekly backup, instance managers (one per node) | 8 Pod Security rules | 106 | 2027-11-29 |
| `exception-longhorn-unconfigurable.yaml` | longhorn-unconfigurable | longhorn-ui, global-manager, driver-deployer | 5 restricted rules | 13 | **2027-05-29** |
| `exception-alloy.yaml` | alloy-node-logs | alloy | 6 rules (host path, root) | 6 | 2027-11-29 |
| `exception-node-exporter.yaml` | node-exporter-host | node-exporter | host namespaces, host path, host ports, volume types | 4 | 2027-11-29 |
| `exception-talos-control-plane.yaml` | talos-control-plane | kube-apiserver, kube-controller-manager, kube-scheduler mirror pods on talos1-3 | host namespaces, host path, host probes, volume types | 33 | 2027-12-13 |
| `exception-music-assistant.yaml` | music-assistant-hostnetwork | music-assistant | host namespaces, non-root (2026-12-21, PTP ports) | 2 | 2027-11-29 |
| `exception-gluetun.yaml` | gluetun-vpn | qbittorrent (gluetun) | capabilities, host path, volume types, non-root, MS-13 (2026-12-21) | 5 | 2027-11-29 |
| `exception-probes.yaml` | probes-no-chart-setting | cert-manager controller + cainjector, kyverno-reports-controller, argo-workflows-workflow-controller, hubble-ui (backend), alloy (config-reloader) | MS-07 | 6 | **2027-06-15** |
| | probes-nothing-to-probe | node-uncordon (pause), unpackerr (web server off) | MS-07 | 2 | 2027-12-15 |
| `exception-rbac.yaml` | longhorn-support-bundle-admin | ClusterRoleBinding longhorn-support-bundle | MS-19 | 1 | 2027-11-29 |
| | rbac-wildcards-by-design | argocd-application-controller, argocd-server, longhorn-role, Role longhorn | MS-20 | 4 | 2027-11-29 |
| | operators-read-secrets | cert-manager ×6, CNPG, Barman Cloud, cilium-operator, trivy-operator, Prometheus operator, longhorn-role, longhorn-csi-secret-role | MS-22 | 13 | 2027-11-29 |
| `exception-api-users.yaml` | cnpg-instance-api-token | every CNPG Postgres pod (matched by its controller owner, a postgresql.cnpg.io Cluster) | MS-14 | 40 pods / 20 clusters | 2027-12-21 |
| | api-users-no-chart-setting | argo-workflows server + controller, CNPG operator, Barman Cloud plugin, metrics-server, alloy | MS-14 | 6 | **2027-06-21** |
| `exception-longhorn-hardening.yaml` | longhorn-hardening-no-setting | all 15 Longhorn components (manager, CSI, engine image, instance managers, recurring jobs, UI, driver deployer, global manager) | MS-13, MS-14, MS-17 | ~63 | **2027-06-21** |
| | longhorn-requests-no-setting | instance managers, engine image, 4 recurring jobs, longhorn-manager (pre-pull init), UI, driver deployer | MS-03 | 14 | **2027-06-21** |
| | longhorn-probes-no-setting | 4 CSI sidecars, CSI plugin, driver deployer, longhorn-manager, UI | MS-07 | 8 | **2027-06-21** |
| `exception-prometheus-digest.yaml` | prometheus-alertmanager-tag-only | Prometheus, Alertmanager (StatefulSets) | MS-17 | 2 | 2027-12-21 |
| `exception-research-worker.yaml` | research-worker-sandbox | research-worker (Hermes' SSH sandbox: apk installs + sshd need root) | capabilities, privilege escalation, run as non-root, MS-13 | 4 | **2027-06-21** |
| `exception-argo-builds.yaml` | argo-builds-rootless-buildkit, argo-builds-crane-registry | Image build pods, only while a build exists (rootless BuildKit; crane is only on gcr.io) | capabilities, privilege escalation, seccomp; MS-16 | varies | 2027-12-25 |
| `exception-netpol-system-namespaces.yaml` | longhorn-no-default-deny | Namespace longhorn-system | MS-10 | 1 | 2027-12-23 |
| | kube-system-no-default-deny | Namespace kube-system | MS-10 | 1 | 2027-12-23 |

## Decisions to check

0. **MS-14 for API users (2026-12-21).** The token is needed and already
   mounted; only the explicit field is missing, and neither the CNPG Cluster
   CRD nor these charts can set it. CNPG pods match on the controller owner
   reference, so a pod that only copies CNPG's labels or name still fails
   (tested with look-alike pods, and `kyverno apply --cluster` per namespace:
   only the intended pods moved Fail -> Skip).

1. **Longhorn UI, global-manager, driver-deployer** aren't privileged; they
   only miss restricted settings (non-root, seccomp, drop capabilities)
   because the Longhorn chart has no securityContext values and Longhorn is a
   Helm source (no kustomize patch step). Excepted with a 6-month expiry.
   The alternative is moving Longhorn to a kustomize `helmCharts` source so
   those pods can be patched.
2. **MS-07 probes (2026-12-15).** Exceptions only where the chart has no
   probe value (6-month expiry, re-check on chart upgrades) or nothing can be
   probed. Everything with a usable endpoint got a real probe instead:
   Argo CD, Grafana's sidecars, Hermes' agent and Alloy's own container.
   Alloy is excepted per workload for its config-reloader, so a future
   regression on the alloy container itself wouldn't show. Tested with
   `kyverno apply --cluster -n <ns> -e exception-probes.yaml`: exactly the
   8 intended results moved Fail -> Skip; monitoring, argocd and hermes were
   unchanged.
3. **gluetun** is excepted per workload, so the qbittorrent container is
   also covered for the same four rules (it doesn't need them today).
   MS-13 was added on 2026-12-21: gluetun edits `/etc/passwd` and
   `/etc/resolv.conf` at startup. The qbittorrent container runs read-only.
   `cilium-writable-root` (MS-13, agent and Envoy) matches by exact
   DaemonSet name or Pod owner, so the read-only operator and hubble-ui
   aren't covered. Tested with `kyverno apply`: a writable copy of the
   operator still fails MS-13.
4. **music-assistant and gluetun** are excepted only for what their design
   needs. Both now include run-as-root as well: gluetun since batch 9 (its
   NET_ADMIN), and music-assistant since 2026-12-21 (the AirPlay 2 PTP ports
   319/320 on the host network). music-assistant runs with a read-only root.
5. **Longhorn MS-03/07/13/14/17 (decided 2026-12-21).** Excepted where
   neither the chart nor a Longhorn setting can change them
   (`exception-longhorn-hardening.yaml`, 6-month expiry: re-check at each
   Longhorn upgrade, MS-17 especially). Left open as fixes: MS-03 for the CSI
   components (`systemManagedCSIComponentsResourceLimits`) and
   longhorn-global-manager (`longhornGlobalManager.resources`), and every
   result on our own `enable-recurring-jobs` hook Job. Tested with
   `kyverno apply --cluster -n longhorn-system` per policy: only those 21 CSI
   and global-manager pods still fail MS-03; everything else moved Fail ->
   Skip. Those fixes were made 2026-12-21 (fix/longhorn-requests): requests
   for both in the Longhorn values, and the hook Job got requests, a
   read-only root and an explicit token.
6. **Talos control plane** matches mirror pods only (the
   `kubernetes.io/config.mirror` annotation), so an ordinary pod named like
   one is still checked.

7. **MS-10 for longhorn-system and kube-system (decided 2026-12-23).** A
   mistake there takes down storage or DNS for the whole cluster, for little
   gain. Matched by exact Namespace name, so every other namespace is still
   checked.

## Deliberately not excepted (fix instead)

- MS-22: Grafana's sidecar, Loki, alloy, kube-state-metrics and
  argo-workflows-server read every Secret but need far less (named Secrets,
  one namespace, or metadata only).
- node-uncordon, CoreDNS, snapshot-controller: fixable Pod Security gaps.
- The LoadBalancer NodePorts (MS-24), and network policies (MS-10) except for
  longhorn-system and kube-system (decided 2026-12-23).

