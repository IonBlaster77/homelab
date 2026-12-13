#!/usr/bin/env bash
#
# Give a Longhorn volume's freed space back to the disks: mark every snapshot
# removed, purge, then trim the filesystem.
#
# Usage: lh-reclaim.sh <namespace> <pvc>
#
# Why: the volumes are ext4 without `discard`, and a trim (weekly-trim in
# kubernetes/platform/storage/longhorn/recurringjob.yaml) only reaches the
# live data and removed snapshots next to it. Space a filesystem freed while
# a snapshot held it stays allocated until that snapshot is removed. Example,
# 2026-12-13: harbor-registry's weekly backup snapshot from 12-06 was taken
# before Harbor's first GC and held 95G per replica; this took it 128G -> 37G.
#
# Safe for backups: Longhorn backups on the NAS are self-contained, and the
# next recurring backup makes a new snapshot (it reads the whole volume once,
# but only uploads blocks the backupstore doesn't already have). It DOES drop
# local rollback snapshots, so don't run it on a volume whose pre-upgrade
# snapshot you still want.
#
# The purge briefly needs extra space on each replica's disk, about the size
# of the newer snapshots it folds in. Longhorn runs at most 5 purges at once;
# this does one volume per call. Removals take up to a minute to register,
# so it waits for them before purging (purging too early does nothing).
set -uo pipefail

ns=$1 pvc=$2
v=$(kubectl -n longhorn-system get volumes.longhorn.io -o json | jq -r --arg ns "$ns" --arg p "$pvc" \
  '.items[] | select(.status.kubernetesStatus.pvcName==$p and .status.kubernetesStatus.namespace==$ns) | .metadata.name')
[ -z "$v" ] && { echo "no Longhorn volume for $ns/$pvc"; exit 1; }
api="/api/v1/namespaces/longhorn-system/services/http:longhorn-backend:9500/proxy/v1/volumes/$v"
lh() { echo '{}' | kubectl create --raw "$api?action=$1" -f -; }
size() { kubectl -n longhorn-system get volumes.longhorn.io "$v" -o json | jq -r '.status.actualSize/1073741824|.*10|floor/10'; }

state=$(kubectl -n longhorn-system get volumes.longhorn.io "$v" -o jsonpath='{.status.state} {.status.robustness}')
before=$(size)
echo "$ns/$pvc ($v): $state, ${before}G"
[ "$state" = "attached healthy" ] || { echo "ABORT: volume must be attached and healthy (a trim needs it mounted)"; exit 1; }
busy=$(kubectl -n longhorn-system get backups.longhorn.io -o json | jq --arg v "$v" \
  '[.items[] | select(.status.volumeName==$v and (.status.state=="InProgress" or .status.state=="Pending"))] | length')
[ "$busy" = 0 ] || { echo "ABORT: a backup of this volume is running; retry after it"; exit 1; }

for s in $(lh snapshotList | jq -r '.data[] | select(.name!="volume-head" and .removed!=true) | .name'); do
  printf '{"name":"%s"}' "$s" | kubectl create --raw "$api?action=snapshotDelete" -f - >/dev/null && echo "  removed $s"
done
for _ in $(seq 1 60); do
  left=$(lh snapshotList | jq '[.data[] | select(.name!="volume-head" and .removed!=true)] | length')
  [ "$left" = 0 ] && break
  sleep 5
done
[ "$left" = 0 ] || { echo "ABORT: $left snapshots still not removed after 5 min"; exit 1; }

lh snapshotPurge >/dev/null && echo "  purge started"
sleep 15
for _ in $(seq 1 180); do
  kubectl get --raw "$api" | jq -e '[.purgeStatus[]? | select(.isPurging==true)] | length == 0' >/dev/null && break
  sleep 10
done
err=$(kubectl get --raw "$api" | jq -r '[.purgeStatus[]? | select(.error!="") | .error] | join("; ")')
[ -z "$err" ] || { echo "PURGE ERROR: $err"; exit 1; }
lh trimFilesystem >/dev/null && echo "  trimmed"
echo "OK ${before}G -> $(size)G (actualSize can take a minute to settle), robustness=$(kubectl -n longhorn-system get volumes.longhorn.io "$v" -o jsonpath='{.status.robustness}')"
