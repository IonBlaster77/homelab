# Restoring etcd from a snapshot

For when etcd **cannot regain quorum**: two or more control-plane members are
gone for good (dead disks, wiped nodes). It is **not** for "the nodes were
powered off": etcd keeps its data on disk and recovers on its own once two of
talos1-3 are back up (2026-12-08 outage).

Snapshots: `10.77.20.20:/volume1/etcd-backups/` (DSM shared folder `etcd-backups`), hourly
(kubernetes/platform/system/etcd-backup), plus manual ones in
`~/homelab/backups/etcd/` on the admin machine.

Upstream reference: Talos "Disaster Recovery" docs
(`talosctl bootstrap --recover-from`).

## 0. Make sure you need this

```bash
talosctl -n 10.77.20.11,10.77.20.12,10.77.20.13 etcd status
talosctl -n 10.77.20.11,10.77.20.12,10.77.20.13 service etcd
```

If any member is healthy and others are merely down, bring the others back
instead. If one healthy member remains and the rest are lost, prefer taking
a **fresh** snapshot from it (`talosctl -n <ip> etcd snapshot db.snapshot`)
over an hourly one: it is newer.

## 1. Pick and check a snapshot

```bash
# From any machine that can mount or copy from the NAS:
cd <etcd-backups folder>
ls -1 etcd-*.db.zst | tail
sha256sum -c etcd-YYYYMMDDTHHMMZ.db.zst.sha256
zstd -d etcd-YYYYMMDDTHHMMZ.db.zst -o db.snapshot
```

You also need the **Talos secrets** (in `talos/*.yaml`, SOPS-encrypted, and
the age key). The snapshot's Kubernetes Secrets are encrypted with the
cluster's `secretboxEncryptionSecret`; without it they can't be read.

## 2. Reset the control planes' etcd

Every remaining control-plane node must have its etcd data wiped and be
waiting for bootstrap (`talosctl service etcd` shows `Preparing`, waiting
for bootstrap). For a node that still has old etcd data:

```bash
talosctl -n <ip> reset --graceful=false --reboot \
  --system-labels-to-wipe=EPHEMERAL
```

Rebuilt/replaced nodes get their config as in
[bootstrap.md](bootstrap.md) Phase 2 (`apply-config --insecure`).

## 3. Bootstrap from the snapshot, on ONE node only

```bash
talosctl -n 10.77.20.11 bootstrap --recover-from=./db.snapshot
```

(Add `--recover-skip-hash-check` only for a raw copy of the etcd data
directory; snapshots taken with `talosctl etcd snapshot` keep their hash.)

The other control planes join as normal members. Watch:

```bash
talosctl -n 10.77.20.11,10.77.20.12,10.77.20.13 etcd members
talosctl -n 10.77.20.11 health --wait-timeout 15m
kubectl get nodes
```

## 4. After the restore

- The cluster is as of the snapshot time. Argo CD re-syncs anything in git
  that changed since; things **not** in git can be up to an hour stale:
  Longhorn volume objects, CNPG-generated credentials, cert-manager issued
  certificates.
- Longhorn: volumes created after the snapshot have data on disk but no
  Volume object; recover them from Longhorn's backup target.
- Check CNPG clusters (`kubectl get clusters.postgresql.cnpg.io -A`); a
  cluster whose primary changed after the snapshot may need a manual
  `kubectl cnpg promote`.
