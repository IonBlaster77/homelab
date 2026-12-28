# Longhorn

The cluster's storage. Every PersistentVolume is a Longhorn volume: a block
device kept as **3 replicas on 3 different nodes**, so a node can die
without losing data. Longhorn also backs every volume up to the NAS on a
schedule, and serves the Kubernetes snapshot API.

| | |
|---|---|
| **URL** | https://longhorn.jupitertech.net (Authentik login, members of `authentik Admins`). Emergency: **https://10.77.20.51** (local user `breakglass`, password in Bitwarden) |
| **Chart** | [`longhorn`](https://github.com/longhorn/charts) from `charts.longhorn.io`, version pinned in `kustomization.yaml` |
| **Namespace** | `longhorn-system` (PSA `privileged`, set by `managedNamespaceMetadata`) |
| **Storage** | It *is* the storage: two disk pools per node, `ssd` (`/var/lib/longhorn`, ~200 GB) and `nvme` (`/var/lib/longhorn-nvme`, ~246 GB) |
| **Backups** | NAS `nfs://10.77.20.20:/volume1/longhorn-backups`: hourly (keep 24) and daily at 02:00 Adelaide (keep 30) |
| **Depends on** | Talos node disk annotations, the NAS (backups) |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application: this folder, which also renders the chart (`helmCharts` in `kustomization.yaml`). Not Server-Side Apply; has `ignoreDifferences` |
| `values.yaml` | 3 replicas, control-plane tolerations, node-down pod deletion, disk pools from node labels, automatic engine upgrades, the NAS backup target (`defaultBackupStore`, no credentials for NFS), metrics |
| `kustomization.yaml` | Renders the chart, lists this folder's own manifests, and patches what the chart has no values for (UI, driver deployer, global manager) |
| `recurringjob.yaml` | one backup per hour: `hourly-backup` every hour except 16:00 UTC (kept 12), `daily-backup` at 16:00 Mon–Sat (kept 14), `weekly-backup` at 16:00 Sun (kept 8); `weekly-trim` (filesystem trim of every volume) Sun 18:30 UTC |
| `storageclass-ssd.yaml` | `longhorn-ssd`, the **cluster default** class (SSD pool) |
| `storageclass-nvme.yaml` | `longhorn-nvme`, opt-in fast class (NVMe pool) for databases |
| `storageclass-nvme-single.yaml` | `longhorn-nvme-single`: NVMe pool, **one replica**, for big re-creatable data (Harbor's image store). No failover if its node is down |
| `storageclass-nvme-double.yaml` | `longhorn-nvme-double`: NVMe pool, **two replicas**, for data that matters but doesn't need three copies (Nextcloud's documents). Survives one node or disk failure |
| `volumesnapshotclass.yaml` | `longhorn-backup-vsc`: CSI snapshots that become NAS backups (`type: bak`) |
| `*-volume-labeler.yaml`, `job-enable-recurring-jobs.yaml` | PostSync hook that labels every volume into the `default` backup group, except the listed exceptions (Prometheus, Loki) |
| `httproute.yaml` | `longhorn.jupitertech.net` → Authentik's proxy → the UI (route lives in the `networking` namespace; the login is set up in `security/authentik/configmap-blueprint-longhorn.yaml`) |
| `break-glass.yaml`, `secret-break-glass.sops.yaml` | The emergency login on 10.77.20.51: a small nginx with a password, independent of Authentik, the Gateway and DNS |
| `networkpolicy.yaml` | Only those two logins (and Homepage's status check) can reach the UI pods |

## How a volume gets backed up

1. An app's PVC creates a Longhorn volume.
2. On the next Argo sync of this app, the hook labels it
   `recurring-job-group.longhorn.io/default=enabled`.
3. The two RecurringJobs back up every volume in that group to the NAS, one backup per hour. Exceptions carry a `backup.jupitertech.net/policy` label (`daily` or `none`); see the hook file.

So a brand-new volume isn't backed up until this app syncs once. Check
nothing is missing:
`kubectl get volumes.longhorn.io -n longhorn-system -L recurring-job-group.longhorn.io/default`.

## Getting in when things are broken

The UI has no login of its own, so something else always has to ask.

1. **Authentik, the Gateway or DNS is down:** https://10.77.20.51, user
   `breakglass`. The certificate is self-signed, so the browser warns.
2. **That doesn't work either** (Cilium down): with cluster admin access,
   `kubectl -n longhorn-system port-forward svc/longhorn-frontend 8080:80`,
   then http://localhost:8080.

To change the emergency password: put a new one in Bitwarden, replace the hash
in `secret-break-glass.sops.yaml` (`htpasswd -nB -C 8 breakglass`), merge. After
the sync, run `kubectl -n longhorn-system rollout restart deploy/longhorn-break-glass`:
that also cancels the login cookies (8 hours) made from the old password.

## Gotchas

- **The chart ships Longhorn's CRDs** (volumes, backups, settings…) and always
  renders them (no chart option to split them out), **so this app has
  `prune: false`.** Losing those CRDs would remove every volume and backup
  record; with pruning on, a chart upgrade that stopped rendering one would
  do exactly that.
- **After every upgrade, check for leftovers.** With pruning off, anything
  the chart drops or renames, and any file you delete from this folder
  (StorageClasses, RecurringJobs, …), stays in the cluster; Argo CD shows it
  as "requires pruning". Delete it by hand once you've checked it's obsolete.
  Never tick **Prune** on a manual sync of this app without reading the diff.
- **Deleting this Application runs Longhorn's uninstaller first.** The chart's
  `pre-delete` hook (`longhorn-uninstall`) becomes an Argo CD PreDelete hook,
  so the Application carries `pre-delete-finalizer.argocd.argoproj.io`: if the
  Application is ever deleted, or pruned by the root app because this folder
  disappeared, Argo CD runs the uninstall Job before removing it.
- **`deleting-confirmation-flag` must stay `false`.** While it is, that
  uninstall Job refuses to remove Longhorn. It is the only thing standing
  between an accidental Application deletion and every volume in the
  cluster. Never set it to `true` unless you really mean to uninstall.
- **Support bundles need cluster-admin back first.** The chart binds the
  `longhorn-support-bundle` ServiceAccount to cluster-admin permanently; we
  drop that binding, and Kyverno's `ms-19-rbac-cluster-admin` now refuses it.
  To make a bundle, set that policy to `Audit` first (PR, see Kyverno's
  README, "What blocks"), and back to `Deny` afterwards. Then run
  `kubectl create clusterrolebinding longhorn-support-bundle --clusterrole=cluster-admin --serviceaccount=longhorn-system:longhorn-support-bundle`,
  generate and download it, then
  `kubectl delete clusterrolebinding longhorn-support-bundle`.
- **Orphans are deleted automatically** (`setting-orphans-and-balance.yaml`).
  Before that, 30 leftover replica folders filled talos4's SSD to Longhorn's
  90% disk-pressure line, and v1.7 then retried an impossible same-node
  replica move every second (~830k error log lines a day). Disk-pressure
  rebalancing is now off (`0`): each node has only one disk per tag, so it
  can never succeed here.
- **Backup crons are UTC.** The daily job's comment explains why 02:00
  Adelaide is `30 16 * * *`, and why it must never share a minute with the
  hourly job (a per-volume lock makes the second one fail).
- **`reclaimPolicy: Delete` on all classes.** Deleting a PVC deletes its
  volume. The NAS backups are the safety net.
- **The SSD pool shares `sda4` with Talos** (40 GB reserved for container
  images and logs); keep an eye on it.
- **`ignoreDifferences`** hides fields that Longhorn and Kubernetes fill in
  (CRD webhook caBundles, Service nodePorts), which would otherwise show as
  permanently OutOfSync.
- **Upgrades:** plan each one in
  [`docs/runbooks/longhorn-upgrade.md`](../../../../docs/runbooks/longhorn-upgrade.md).
  Longhorn can't be downgraded, and goes one minor version at a time. After
  the chart upgrade, every existing volume's engine upgrades by itself, one
  volume per node at a time (`concurrentAutomaticEngineUpgradePerNodeLimit: 1`).
  Set to 0 since 2026-12-28 for a patched-engine test; back to 1 before an upgrade.
