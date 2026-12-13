# Descheduler

Nightly rebalancing of pods across nodes. Added 2026-11-07 after the OOM
protection rollout (docs/projects/oom-protection.md) left talos3 at 84% of its
memory requested while the other nodes sat at 40–47%.

## Why

The Kubernetes scheduler only places a pod when it starts, on the node with
the most unreserved room, and never moves it afterwards. So a wave of restarts
(an upgrade, a node drain, a resources change) piles pods onto whichever node
was emptiest at that moment, and they stay there.

The descheduler evicts a few pods from over-full nodes. The normal scheduler
then restarts them on emptier nodes.

## What it does here

- Runs as a CronJob at **03:30 Australia/Adelaide**, nightly.
- **LowNodeUtilization on CPU and memory requests.** A node gives up pods
  while it is over 80% CPU or 70% memory requested; only nodes under 50% of
  both receive them. Until 2026-11-21 this was memory-only, because CPU
  requests sat near 85-95% on all four nodes and there was nowhere to move
  anything; talos5 and talos6 changed that.
- **RemoveDuplicates** and **RemovePodsViolatingTopologySpreadConstraint**,
  so replicas of one app don't stay stacked on one node.
- At most **3 evictions per node and 8 in total per run** (was 2/5): the
  cluster converges over a few nights instead of churning.
- `nodeFit: true`: a pod is only evicted if it fits on another node.

## What it never touches

- kube-system, longhorn-system, adguard (DNS) and kea (DHCP). AdGuard and Kea
  use Recreate Deployments, so an eviction would be an outage. trivy-system is
  also excluded, to avoid scan churn.
- System-critical pods, DaemonSet pods and bare pods (DefaultEvictor
  defaults).
- Anything a PodDisruptionBudget protects. The CNPG primary PDB allows 0, so
  **database primaries never move**: rebalance those by hand with
  `kubectl cnpg promote <cluster> <standby>`. The `CNPGPrimariesConcentrated`
  alert (prometheusrule-cnpg.yaml) fires when a node holds more than one above
  an even spread, `ceil(primaries / nodes) + 1` (5 with 19 clusters on 6 nodes).

Pods with PVCs **are** allowed to move (Prometheus, Harbor, CNPG standbys):
Longhorn re-attaches the volume on the new node, which takes about 30–60 s.
Prometheus takes a few minutes to replay its WAL.

## Operating it

- Run it now: `kubectl -n descheduler create job --from=cronjob/descheduler descheduler-manual-$(date +%s)`,
  then read the job's log. It names every eviction and the node usage it saw.
- Pause it: set `suspend: true` in values.yaml.
- Network policy (`networkpolicy.yaml`, MS-10): default deny, plus egress to
  the API server on 6443, the only connection Hubble saw in 7 days. If a run
  logs API timeouts, look for drops: `hubble observe -n descheduler
  --verdict DROPPED`.
- Upgrades: bump `version` in kustomization.yaml. Descheduler minors track
  Kubernetes minors (0.35.x for Kubernetes 1.35).
- Since 2026-12-13 it runs our patched copy of the upstream image: the same
  program rebuilt from source with a newer Go and fixed Go libraries
  (`supply-chain/descheduler.patch.yaml`). A chart/image bump PR from
  Renovate changes `upstreamImage` there; re-run patch-go for the new version
  (or go back to upstream if it has the fixes) in the same PR.
