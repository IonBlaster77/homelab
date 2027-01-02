# Operational scripts

Helpers for node-by-node maintenance (Talos upgrades, drains, reboots). They
run from a workstation with `kubectl`, `talosctl` and the `kubectl cnpg`
plugin configured for the cluster. Each script calls its siblings from its own
directory, so run them from anywhere.

| Script | Changes the cluster? | What it does |
|---|---|---|
| `canary/canary.py check\|swap\|storage` | test pods only; `swap --yes` **yes** | Is a new Cilium or Longhorn image on one node safe for the rest? PASS or FAIL (`docs/runbooks/canary-test.md`) |
| `cnpg-lag.sh [ns/cluster ...]` | no | Primary, replication state, lag and node for each CNPG cluster |
| `cnpg-move.sh <ns> <cluster> <target-pod>` | **yes** | Controlled switchover to a replica (refuses if it is >1 MiB behind), waits until healthy |
| `cnpg-move-batch.sh <ns>:<cluster>:<pod> ...` | **yes** | `cnpg-move.sh` for several clusters, stops at the first failure |
| `cnpg-reissue-logins.sh <ns>/<cluster> [--apply]` | only with `--apply` | New P-384 replication logins for a CNPG cluster made before 1.31 (`docs/projects/central-ca.md`, step 4), with checks before and after |
| `lh-replicas.sh <volume> <count>` | **yes** | Set a Longhorn volume's replica count, wait until healthy |
| `lh-reclaim.sh <ns> <pvc>` | **yes** | Give a volume's freed space back to Longhorn: remove all its snapshots, purge, then trim (backups on the NAS are untouched) |
| `harbor-ghcr-replication.sh` | **yes** (Harbor) | Set up Harbor's copy of its own patched images (`homelab/patched/harbor-*`) to GHCR and the GHCR logins; `ENABLE=1`, `RUN=1` (copy matching images now), `STATUS=1` |
| `harbor-image-test/run.sh` | test pod only | Test new patched Harbor images on a throwaway Harbor beside the real one, and compare its answers with the images in use |
| `talos-upgrade-node.sh <node> <ip>` | **yes** | Upgrade one node with a power cycle, print a health summary |
| `wait-node-settled.sh <node> [minutes]` | no | Wait for Longhorn volumes and Cilium health, then check etcd and pods |

## Upgrading Talos, one node at a time

Proven on the 1.13.12 -> 1.14.6 rollout (2026-11-22). Workers first, with one
canary worker proven before the rest; control-plane nodes last, the etcd
leader last of all.

1. **Commit the new installer** to `talos/*.yaml` (with `sops edit`, never a
   plain editor: it breaks the SOPS MAC). `talos-upgrade-node.sh` reads the
   image from `talos/worker.yaml`; or pass `IMG=`.
2. **Before each node:**
   - Move its CNPG primaries to replicas on other nodes (`cnpg-lag.sh` shows
     where they are, `cnpg-move-batch.sh` moves them, matrix last). A drain
     also switches them over, but on its own schedule.
   - If it holds the only replica of a volume (`kubectl get
     volumes.longhorn.io -n longhorn-system` with `numberOfReplicas` 1), add a
     temporary second one: `lh-replicas.sh <volume> 2`.
3. **Upgrade:** `talos-upgrade-node.sh <node> <ip>`; for a control-plane node,
   `EP=<another control-plane IP> talos-upgrade-node.sh ...`.
4. **Wait:** `wait-node-settled.sh <node>` until it prints SETTLED (about
   15 min). Don't start the next node before that.
5. **After the last node:** set temporary replicas back to 1
   (`lh-replicas.sh <volume> 1`), and spread the CNPG primaries out again:
   moving them node by node tends to pile them all on the last node upgraded.

Drain blocked by Longhorn (2026-12-10, talos1): `node-drain-policy` is
`block-if-contains-last-replica`, so the drain times out on the node's
`instance-manager` pod while the node holds the only *healthy* replica of any
volume. Check replicas (`replicas.longhorn.io`, `spec.nodeID`), not where the
volume is attached: a single-replica volume whose pod moved away keeps its
healthy replica on the old node until the best-effort data-locality rebuild on
the new node finishes (the 40 GiB Prometheus volume took ~15 min). Wait for it
or add a temporary replica (step 2), then rerun the upgrade; a failed drain
leaves the node cordoned on the old version, which is safe.

Known noise: longhorn-manager may crash-loop for about a minute after boot
(Longhorn bug, recovers on its own); a few boot-time SELinux AVC denials are
normal in permissive mode.
