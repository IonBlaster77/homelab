# etcd-backup

Hourly etcd snapshots onto the NAS, so losing two control-plane disks is a
restore, not a rebuild. Added after the 2026-12-08 outage (five nodes powered
off at once): until then the only snapshots were manual ones on a laptop.

| | |
|---|---|
| **URL** | None |
| **Images** | `ghcr.io/siderolabs/talosctl` (init), `python:3.15-slim` |
| **Namespace** | `etcd-backup` (Pod Security `restricted`) |
| **Storage** | NFS v3 `10.77.20.20:/volume1/etcd-backups` (own shared folder, 10 GB quota; static PV) |
| **Depends on** | `machine.features.kubernetesTalosAPIAccess` on talos1-3 (see below), the NAS |

## How it works

Every hour at :17 UTC the `etcd-backup` CronJob:

1. **snapshot** (init container): `talosctl etcd snapshot` against
   talos1-3's Talos API (whichever answers), into an emptyDir. It
   authenticates with a **Talos** ServiceAccount whose certificate carries
   only `os:etcd:backup`: it can take snapshots and do nothing else.
2. **store** (`backup.py`): compresses with zstd level 3 onto the NAS, reads
   the file back and fully decompresses it before keeping it, writes a
   `.sha256` beside it, then prunes.

Retention: newest **48 hourly**, newest per day for **30 days**, newest per
month for **12 months** (about 90 files, ~8 GB at ~89 MB each). Only files
named `etcd-YYYYMMDDTHHMMZ.db.zst` are pruned; manual snapshots with any other
name (e.g. `etcd-20261208T1334Z-talos2.db.zst`) are kept forever.

## NAS side

The `etcd-backups` shared folder is its own share, so a full Longhorn
backupstore can't stop etcd snapshots (the 500 GB `longhorn-backups` quota
filled on 2026-12-18; until 2026-12-19 snapshots were meant to go to
`longhorn-backups/etcd-snapshots/`, but no hourly run ever succeeded).

| Setting | Value | Why |
|---|---|---|
| Quota | 10 GB | ~90 files at retention; snapshots shrank after the 2026-12-12 defrag |
| Recycle bin | **Off** | Pruned files would otherwise pile up in `#recycle` against the quota |
| Permissions | Read/Write for DSM user `svc-etcd-backup` only | |
| NFS rule | `10.77.20.0/24`, Read/Write, squash **No mapping**, `sys` | The kubelet mounts it, so the NAS sees node IPs |

`svc-etcd-backup` is uid **1033**, gid 100 (`users`); every application
(DSM, SMB, SFTP, ...) is denied, so it can't log in anywhere. The job runs as
that uid because the NAS refuses uids that aren't DSM users. If the user is
ever recreated its uid changes: check with `ssh admin@10.77.20.20 id
svc-etcd-backup` and update `cronjob.yaml`.

It mounts with **NFS v3**: an NFSv4 mount of the new share failed with "No
such file or directory" on 2026-12-19 while v3 worked (see `storage.yaml`).

Alerts (`prometheusrule.yaml`, warning): `EtcdBackupStale` (no success in
3h) and `EtcdBackupNeverSucceeded`. A failing run also raises the stock
`KubeJobFailed`.

## Talos side (must be applied before this app syncs)

`talos/talos1-3.yaml` and `talos/controlplane.yaml` carry:

```yaml
machine:
  features:
    kubernetesTalosAPIAccess:
      enabled: true
      allowedRoles: [os:etcd:backup]
      allowedKubernetesNamespaces: [etcd-backup]
```

It applies **without a reboot** (checked with `--dry-run` on all three).
Apply one node at a time:

```bash
for n in 1 2 3; do
  sops -d talos/talos$n.yaml | talosctl -n 10.77.20.1$n apply-config --mode=auto -f /dev/stdin
done
kubectl get crd serviceaccounts.talos.dev   # exists once the feature is on
```

Until then the `talos.dev/v1alpha1 ServiceAccount` in `serviceaccounts.yaml`
has no CRD and the Argo CD sync fails on it.

## Run it now / check it

```bash
kubectl -n etcd-backup create job --from=cronjob/etcd-backup manual-$(date +%s)
kubectl -n etcd-backup logs job/<name> -c snapshot
kubectl -n etcd-backup logs job/<name> -c store
```

## Restoring

See [docs/runbooks/etcd-restore.md](../../../../docs/runbooks/etcd-restore.md).

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application for this folder. Server-Side Apply |
| `kustomization.yaml` | Lists the manifests below; generates the script ConfigMap |
| `namespace.yaml` | Namespace, PSA `restricted` |
| `networkpolicy.yaml` | Default deny; egress only to TCP 50000 on the nodes (Talos API) |
| `serviceaccounts.yaml` | Kubernetes SA (no token) and the Talos SA (`os:etcd:backup`) |
| `storage.yaml` | Static NFS PV + PVC for the NAS folder (`soft` mount, so a lost NAS fails the job instead of hanging it) |
| `cronjob.yaml` | The hourly job |
| `backup.py` | Compress, verify, store, prune |
| `prometheusrule.yaml` | Stale / never-succeeded alerts |
