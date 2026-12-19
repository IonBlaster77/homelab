# RustFS upgrades

RustFS is one pod on one Longhorn volume (`rustfs-data`), and it holds the
only WAL archive and base backups of every CNPG cluster. Plan each version
bump here before merging it. Times are Adelaide time.

## 1.0.7 → 1.1.0 (Renovate #1052)

**Planned 2026-12-19. Rehearsed the same evening on a restored copy: all
checks passed, and 1.0.7 still reads the data afterwards. The upgrade itself
has not run yet.**

### What changes

- Image only: `docker.io/rustfs/rustfs` 1.0.7 → 1.1.0, pinned by digest
  (`deployment.yaml`). 1.1.0 is about 1,000 changes since 1.0.7
  ([release notes](https://github.com/rustfs/rustfs/releases/tag/1.1.0)).
- Fixable Critical/High (Trivy 0.77.0): 13 → 0. The 13 are Alpine packages.
- Upstream's only "before you upgrade" warning is for pools with different
  erasure-set widths: 1.1.0 refuses to start with that layout. We run one
  pool with one drive (`args: ["/data"]`), so it doesn't apply.
- Upstream's known limitations that touch us:
  - **Memory:** their test peaked at 308 MiB on 1.1.0 against 186 MiB on
    1.0.7. Ours ran 400–670 MiB over the last 7 days, against a 2 Gi limit.
  - **Bulk deletes** (`DeleteObjects`) were slow on a 256-drive cluster.
    Barman deletes old WAL in batches during retention cleanup, so check the
    first nightly cleanup after the upgrade.
  - **Lifecycle rules are validated more strictly** (#10453, #10574). Our two
    rules (README, "Bucket lifecycle rules") must still read back. In the
    rehearsal both read back unchanged, and re-applying them was accepted.
- 1.0.7 already runs the "on-demand migration" component that 1.1.0 lists,
  so it isn't new.

### Who notices the outage

The Deployment is `Recreate`, so RustFS is down for about 30–60 s, longer if
the pod lands on another node and the volume has to move.

| Client | While RustFS is down |
|---|---|
| CNPG, 19 clusters (Barman Cloud plugin) | WAL archiving fails. Postgres keeps the WAL in `pg_wal` and retries, so a short outage loses nothing. `LastFailedArchiveTime` (for: 1m) fires and then clears |
| Langfuse | Event and media uploads fail, so traces sent during the outage can be dropped |
| Forgejo | Requests that touch object storage (attachments, LFS, avatars) fail |

### When

- Not 1:30–4:30am: CNPG base backups run 1:30–4:20am and Longhorn's daily
  backup at 2:30am.
- Start a few minutes after the hourly Longhorn backup of `rustfs-data`
  completes (it starts at :30 past each hour).
- Before the Longhorn 1.13.1 upgrade: that upgrade's rollback material
  includes fresh CNPG backups, which are stored here.

### Step 0: rehearsal on a restored copy (no impact, ~1 hour)

1.1.0 is a big release of a young project, and this volume holds the only
copy of every database's WAL archive. A rehearsal on a copy also proves that
the NAS backup of `rustfs-data` restores.

1. Find the newest `Completed` backup of the volume:
   `kubectl -n longhorn-system get backups.longhorn.io -l backup-volume=<volume>`
   (the volume is the PVC's `spec.volumeName`).
2. Restore it to a one-replica NVMe volume on a worker, in a scratch
   namespace (`rustfs-rehearsal`, PSA `restricted`, a default-deny
   CiliumNetworkPolicy, no Service). You need:
   - a temporary Longhorn node tag (e.g. `rehearsal` on talos4, in
     `nodes.longhorn.io` `spec.tags`);
   - a temporary StorageClass with 1 replica, `diskSelector: nvme`,
     `nodeSelector: rehearsal` and `dataLocality: disabled`.
     `longhorn-nvme-single` has no node selector, so it could put the copy
     on a control-plane disk;
   - a pre-provisioned `VolumeSnapshotContent` with
     `source.snapshotHandle: bak://<volume>/<backup-name>`, class
     `longhorn-backup-vsc` and **`deletionPolicy: Retain`**. Retain matters:
     the class's `Delete` policy would delete the real NAS backup when the
     rehearsal objects are cleaned up;
   - a `VolumeSnapshot` bound to it;
   - a 70Gi PVC from that snapshot with the temporary class.

   The restore reads from the NAS and writes to the worker's NVMe. 66 GiB
   took 30 minutes.
3. Pre-pull both images on that worker. Run a pod pinned to it with the new
   image, the Deployment's securityContext and env, and a throwaway root key
   in a Secret in the scratch namespace. Root credentials come from env, so
   the real `rustfs-root` Secret stays in its namespace.
4. Through `kubectl port-forward` (README, "Bucket lifecycle rules"), compare
   against production (record production first, same calls):
   - the startup log (format, heal, migration messages, errors);
   - ListBuckets;
   - versioning on `cnpg` is `Enabled`;
   - `GET ?lifecycle` on `cnpg` and `langfuse` returns the README's rules;
   - a few older WAL objects of one cluster download with the same sha256
     as from production.
5. Write path, on the copy only:
   - PUT test objects under `cnpg/rehearsal-test/`;
   - `DeleteObjects` a batch of them (versioned bucket: expect delete
     markers);
   - re-PUT both lifecycle rules (with `Content-MD5`);
   - read it all back.
   Then leave it 10 minutes and watch memory once the scanner starts.
6. Downgrade test: stop the pod and start the old image on the same volume.
   Repeat steps 4–5's reads, including the objects the new version wrote.
   If they read, rollback is an image revert. If not, rollback needs the
   snapshot revert below.
7. Delete the pod, PVC, VolumeSnapshot, VolumeSnapshotContent, namespace and
   temporary StorageClass, and remove the node tag. Check that the backup is
   still `Completed` in Longhorn.

**Rehearsal result, 2026-12-19, 6:56–7:50pm** (backup of 6:32pm, 66 GiB,
restored to talos4 NVMe):

- **1.1.0:**
  - It kept the existing format (`should_init_erasure_disks: false`,
    `no_heal_required`).
  - Storage and IAM were ready less than 1 s after the process started.
    Ready after 55 s, nearly all of it volume attach. Production's liveness
    probe allows ~150 s.
  - No errors. The warnings are expected for our setup: no parity on one
    drive, no KMS, profiling not built in, file log falling back to stdout.
    There was also one "capacity scan timed out" (3.7 s against a 3.6 s
    dynamic timeout).
- **Matches production:** the buckets (`cnpg`, `forgejo`, `langfuse`),
  `cnpg` versioning and both lifecycle rules. Four `kea-db` WAL files are
  byte-identical.
- **Write path:**
  - 51 PUTs (incl. 20 MiB) read back identical.
  - `DeleteObjects` of 20 took 0.12 s with no errors (20 delete markers).
  - Both lifecycle rules re-applied with HTTP 200.
- **Memory:** settled at ~560 MiB after a scanner start, idle (no client
  traffic). Production ran 526 MiB at the time.
- **Downgrade:** 1.0.7 started on the same volume afterwards. Ready in 18 s,
  no errors, all reads identical, including the 1.1.0-written objects and
  delete markers. It logged "Scanner dirty journal requires a full scan"
  once (it discards 1.1.0's scanner state and rescans). **So rollback is an
  image revert.**

### Step 1: pre-checks and rollback point (T-10 min)

- All 19 CNPG clusters show `ContinuousArchiving=True`:
  `kubectl get clusters.postgresql.cnpg.io -A -o json | jq -r '.items[] | "\(.metadata.name) \([.status.conditions[]|select(.type=="ContinuousArchiving")|.status][0])"'`.
- `rustfs-data` is healthy with 3 replicas, and `df /data` is below 80%.
- Save the bucket list, `cnpg` versioning and both lifecycle rules to a
  scratch file (no keys in it).
- Pre-pull the image (273 MB) on the pod's node with `talosctl image pull`.
  If that is a control plane, watch etcd fsync while it pulls.
- Take a Longhorn snapshot `rustfs-data-pre-1-1-0-<yyyymmdd>` (instant).
  The hourly NAS backup from a few minutes earlier is the off-cluster copy.

### Step 2: merge #1052

Argo CD syncs the `rustfs` app by itself. Watch the pod become Ready and read
its log from the start.

### Step 3: verify (first 15 min)

- S3: ListBuckets, `cnpg` versioning and both lifecycle rules match the
  saved copy, and the newest WAL object downloads.
- CNPG: all 19 back to `ContinuousArchiving=True` within 5 minutes,
  `cnpg_pg_stat_archiver_last_archived_time` moving, and
  `LastFailedArchiveTime` cleared. An on-demand `Backup` of one small cluster
  (e.g. `kea-db`) completes.
- Langfuse: no S3 errors in the web/worker logs, and new traces arrive.
- Forgejo: `/api/healthz` passes and an attachment or avatar loads.

### Step 4: watch

- For 30+ minutes: memory against the 400–670 MiB baseline (limit 2 Gi),
  restarts, and disk use.
- The next hourly NAS backup of `rustfs-data` completes.
- Next morning: all 19 scheduled base backups `Completed`, no
  `DeleteObjects` timeouts in the Barman sidecar logs during retention
  cleanup, and the `cnpg` bucket's size in line with the day before
  (noncurrent expiry still running).

### Rollback

- **1.1.0 won't start, or data reads fail:** revert #1052 (back to 1.0.7).
  The rehearsal showed 1.0.7 reads a volume 1.1.0 has run on, including
  objects 1.1.0 wrote.
- **1.0.7 can't read the data either** (not expected after the rehearsal): scale the Deployment to 0, revert `rustfs-data` to the
  pre-upgrade snapshot (volume detached, maintenance mode), and scale it back
  up. WAL archived between the snapshot and the revert is then missing from
  the archive. Take an on-demand base backup of every cluster afterwards, so
  point-in-time recovery is continuous from then on.
- Delete the snapshot after a few clean days.
