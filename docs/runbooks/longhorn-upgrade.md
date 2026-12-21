# Longhorn upgrades

Longhorn can't be downgraded, so every upgrade is one-way. Plan each one here
before merging it. Times are Adelaide time.

## 1.13.0 → 1.13.1 (Renovate #1010)

**Planned 2026-12-19, canary added 2026-12-21, not run yet.** Do the RustFS 1.1.0 upgrade
(`rustfs-upgrade.md`) first and let it run clean for a day: the database
backups this plan relies on are stored there.

### What changes

Taken from `helm template` of both chart versions with our values:

- **Chart** 1.13.0 → 1.13.1 (`app.yaml`). Three CRDs get schema updates.
  The longhorn-manager DaemonSet, driver-deployer and global-manager change
  only their images. The `longhorn-post-upgrade` Job runs as a PostSync
  hook. Nothing is added or removed.
- **Images:** manager, engine, instance-manager, share-manager and
  backing-image-manager go to v1.13.1. support-bundle-kit goes 0.0.98 → 1.1.5.
  The CSI sidecars move to Longhorn's 2026-12-10 rebuilds, including
  **csi-resizer v2.2.1 → v2.3.1**.
- **This PR also drops our CSI sidecar pins** from `values.yaml`. Their
  comment said to drop them at 1.13.1, and the chart's tags are newer
  rebuilds of the same versions. All six sidecars scan at 0 fixable
  Critical/High.
- **Fixable Critical/High (Trivy 0.77.0):** manager 54 → 3, engine 52 → 5,
  instance-manager 84 → 7. This upgrade replaces the planned copa patch of
  Longhorn core.
- **Fixes that matter to us** (all our volumes are V1):
  - no more data loss in a rebuild with concurrent unaligned writes;
  - no more missing data after a fast rebuild that follows a snapshot purge;
  - the instance-manager panic during a rebuild is fixed (it took down
    every V1 engine on the node);
  - a manager that is briefly not ready no longer triggers auto-balance
    rebuilds (it now waits 3 minutes);
  - a failed purge/restore status request is retried instead of failing the
    replica.
- **Doesn't apply to us:**
  - the V2 Data Engine notes (all 77 volumes are V1);
  - the iSCSI rule dropped from the instance-manager NetworkPolicy (it needs
    `restrictInternalTraffic=true`; ours is false, and longhorn-system has
    no NetworkPolicies);
  - legacy linked clones.
- **Kubernetes v1.34 or later is required.** We run v1.36.8.

### What the upgrade does, in order

1. CRDs update. The longhorn-manager DaemonSet rolls one node at a time.
   Volumes stay attached and keep serving I/O.
2. driver-deployer redeploys CSI: the attacher, provisioner, resizer and
   snapshotter Deployments and the longhorn-csi-plugin DaemonSet roll. PVC
   create, attach and resize pause for a moment.
3. A new engine-image DaemonSet starts on all 6 nodes, and each node gets a
   second instance-manager pod. Each one requests 12% of the node's CPU
   (about 474m). The old ones stay until nothing uses them.
4. Engine upgrade, **as a canary** (prep PR A sets
   `concurrentAutomaticEngineUpgradePerNodeLimit: 0`, so merging #1010
   upgrades only the managers and CSI; every volume stays on the 1.13.0
   engine, which the 1.13.1 manager runs as before):
   - wave 1 by hand: 2 small non-database volumes on a worker (talos5) and
     2 on a control plane (talos2);
   - wave 2 by hand: one CNPG *replica* volume on each of those nodes;
   - then PR B sets the limit back to 1 and the other ~69 attached volumes
     move automatically, one volume per node at a time.
   Each attached volume's engine and replicas move live to the new instance
   manager, with a short I/O pause per volume. 75 are attached (talos1 and
   talos4 have 17 each, the longest queues); the 2 detached ones upgrade
   offline. Expect 20–40 minutes for the automatic part.
5. The old instance-manager pods and engine image go once nothing uses them.

### Risks and how this plan handles them

| Risk | Mitigation |
|---|---|
| During the manager roll, the other nodes still run 1.13.0. A 1.13.0 manager rebuilds the replicas of a node whose manager is restarting (`replicaAutoBalance: best-effort`). This is fixed only in 1.13.1 | Prep PR A sets `defaultSettings.replicaAutoBalance: disabled` before the upgrade, and PR C sets `best-effort` again once every volume is on 1.13.1. Change it in git, not by hand: the upgrade re-applies the default-settings ConfigMap |
| Image pulls on the control planes stall etcd: instance-manager 429 MB, engine 165 MB, manager 116 MB and the CSI sidecars ~190 MB, ~900 MB per node | Pre-pull on every node one at a time. Watch etcd on the control planes and pause between them |
| A new instance-manager pod can't schedule. talos4 is at 85% CPU requested (561m free) and needs ~474m | Check that every node has ≥ 500m free right before. If not, move a movable pod off that node first |
| An engine upgrade stalls on an unhealthy or rebuilding volume | Pre-check: all attached volumes `healthy`, no rebuilds. Watch the upgrade count |
| Hourly backups (~76 minutes each, so nearly continuous) overlap live engine upgrades | Accept it: an interrupted backup errors and is retried the next hour. Afterwards, check that no backup is left in `Error` |
| No downgrade | Fresh off-cluster copies first (step 1) |
| csi-resizer v2.3.x crash-looped next to manager 1.13.0 (tried 2026-11-28) | The new manager and resizer arrive together in this chart. The smoke test includes a resize |

What protects the data off-cluster:

- **36 volumes** in the `default` recurring-job group back up to the NAS
  every hour.
- **39 database volumes** are in `no-backup`: Barman protects them through
  RustFS.
- **Loki and one Prometheus volume** aren't backed up at all.

### When

- Daytime, a 2-hour window (the canary adds 30–45 minutes), with someone
  around.
- Not 2:00–4:30am: Longhorn's daily backup runs at 2:30am and CNPG base
  backups 1:30–4:20am.

### Step 0: prep PR A

PR A sets two temporary values in `values.yaml`:

- `defaultSettings.replicaAutoBalance: disabled`: no rebuild wave while old
  and new managers run side by side (the risk table).
- `defaultSettings.concurrentAutomaticEngineUpgradePerNodeLimit: 0`: no
  engine moves on its own, so the canary decides when volumes move.

Merge it a day or more before, and check:

```bash
kubectl -n longhorn-system get settings.longhorn.io replica-auto-balance concurrent-automatic-engine-upgrade-per-node-limit -o custom-columns=N:.metadata.name,V:.value
```

shows `disabled` and `0`. Nothing else changes while 1.13.0 runs.

### Step 1: pre-checks and fresh copies (T-30 min)

- All attached volumes are `healthy`, none is rebuilding, and none is
  degraded or faulted.
- Every node has ≥ 500m CPU requestable (`kubectl describe node`, "Allocated
  resources").
- The backup target is `available` and no `backups.longhorn.io` is in
  `Error`. The newest hourly backup of each `default`-group volume is
  `Completed`.
- An on-demand CNPG `Backup` of all 19 clusters (they go to RustFS), all
  `completed`.

### Step 2: pre-pull

Run `talosctl image pull` for the manager, engine, instance-manager and the
six CSI sidecar images: talos4, talos5 and talos6 first, then talos1, talos2
and talos3 one at a time. Watch etcd WAL fsync on the control planes and wait
for it to settle before the next node.

### Step 3: merge #1010

The chart version is in `app.yaml`:

1. Merge.
2. Refresh `bootstrap-apps` and wait for the `longhorn` app's
   `spec.sources[0].targetRevision` to read `1.13.1`.
3. Refresh `longhorn` and wait for Synced/Healthy, with the post-upgrade Job
   succeeded.

### Step 4: watch the manager and CSI rollout (every minute)

- The manager DaemonSet has rolled on all nodes, and the CSI pods run the
  new tags.
- The new engine image is `deployed` on all 6 nodes, and every node has a
  new instance-manager pod Running.
- All 77 volumes still report `currentImage` 1.13.0 (the canary hasn't
  started) and every attached volume is `healthy`.
- etcd fsync and the CNPG clusters are healthy.

If anything here is wrong, stop: the volumes are still on the old engine,
and the managers can't go back, so fix forward from here.

### Step 5: canary

Move a volume's engine by setting its image; Longhorn does the same live
upgrade it would do automatically:

```bash
NEW=docker.io/longhornio/longhorn-engine:v1.13.1
up() { kubectl -n longhorn-system patch volumes.longhorn.io "$1" --type merge -p "{\"spec\":{\"image\":\"$NEW\"}}"; }
img() { kubectl -n longhorn-system get volumes.longhorn.io "$1" -o jsonpath='{.status.currentImage} {.status.robustness}{"\n"}'; }
```

Use the volume names (`pvc-...`) from
`kubectl -n longhorn-system get volumes.longhorn.io`. Check right before that
each one is still attached on the node named here.

**Wave 1: small volumes, no database** (chosen 2026-12-21):

| Node | Volume (PVC) | Why |
|---|---|---|
| talos5 (worker) | `trivy-system/data-trivy-server-0` | Scanner DB cache, rebuilt from upstream if lost |
| talos5 | `media/radarr-config` | Small app config, hourly NAS backup |
| talos2 (control plane) | `harbor/harbor-jobservice` | 1Gi job logs |
| talos2 | `media/qbittorrent-config` | Small app config, hourly NAS backup |

One at a time: `up`, then wait until `img` shows 1.13.1 and `healthy`
(about a minute). Then check the app is fine: Trivy server `/healthz`, the
Radarr UI, a Harbor UI page, qBittorrent's web UI.

**Hold for 15 minutes.** Watch the 4 volumes stay `healthy`, the new
instance-manager pods on talos2 and talos5 (memory, restarts, logs), and etcd
on talos2.

**Wave 2: one database replica per node.** Choose a CNPG *replica*, never a
primary (`kubectl get clusters.postgresql.cnpg.io -A` shows each primary).
Candidates: `paperclip-db-2` (talos2) and `streamystats-db-2` (talos5); check
they're still replicas on the day. After `up`, check the cluster stays
healthy, replication lag returns to ~0, and WAL archiving still works.

**Hold for 15 minutes**, then go on only if all 6 canaries are `healthy`, no
instance manager restarted, and nothing new shows in the Longhorn manager
logs.

**If a canary faults:** don't merge PR B. Salvage that volume per "If
something goes wrong"; the other volumes stay on the old engine meanwhile,
which 1.13.1 supports.

### Step 5b: PR B

PR B sets `concurrentAutomaticEngineUpgradePerNodeLimit: 1` again (auto
balance stays `disabled` until step 7). Merge it, refresh `longhorn`, and
watch the rest move:

```bash
kubectl -n longhorn-system get volumes.longhorn.io -o json | jq '[.items[].status.currentImage]|group_by(.)|map({(.[0]):length})'
```

etcd fsync, CNPG clusters healthy, and no volume degraded or faulted.

### Step 6: verify

- 77/77 volumes are on v1.13.1 and every attached volume is `healthy`.
- The old instance-manager pods are gone, and the old engine image shows 0
  references. Delete it if Longhorn hasn't.
- Smoke test in a scratch namespace:
  1. A 1Gi `longhorn-ssd` PVC and a pod that writes and reads a file.
  2. A VolumeSnapshot.
  3. Expand the PVC to 2Gi and check the filesystem grew. This exercises the
     new resizer.
  4. Delete it all.
- A manual backup of one small volume to the NAS completes.
- The Longhorn UI loads, the Longhorn metrics targets are up, and all Argo CD
  apps are Synced/Healthy.

### Step 7: PR C

PR C sets `defaultSettings.replicaAutoBalance: best-effort` again, once
every volume is on 1.13.1 (step 6). Merge it. Check the setting, and that no
wave of rebuilds follows (replicas should already be balanced).

### Step 8: watch

- For 30+ minutes: instance-manager memory and restarts, and the volumes
  stay `healthy`.
- For a day: disk load. After an upgrade Longhorn may purge old snapshots
  (another homelab saw days of disk saturation after one; ours are smaller,
  with a weekly trim, but watch node disk I/O and IO pressure).
- The next hourly backup cycle finishes with nothing in `Error`.
- Next morning: the CNPG base backups and the Longhorn daily backup
  completed.

### If something goes wrong

- **A volume faults during its engine upgrade:**
  1. Stop further automatic upgrades by setting
     `concurrentAutomaticEngineUpgradePerNodeLimit: 0` in git (or, during
     the canary, just don't merge PR B).
  2. Check the volume's replicas and salvage per the Longhorn docs.
  3. If that fails, restore from its NAS backup, or for a database from
     Barman.
- **A new instance-manager pod is Pending:** free CPU on that node; the
  upgrades then resume by themselves.
- **CSI attach or provisioning fails:** check the driver-deployer and CSI pod
  logs. Running volumes aren't affected.
- **No downgrade:** fix forward. Don't set the chart back to 1.13.0.
