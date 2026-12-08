"""Compress the etcd snapshot the init container took, store it on the NAS, prune.

Runs as the main container of the etcd-backup CronJob (see README.md):
  1. /work/etcd.db was written by `talosctl etcd snapshot` (init container).
  2. Stream it through zstd (level 3, stdlib compression.zstd, Python 3.14+)
     into a hidden .partial file on the NFS share, fsync, then read it back
     and hash it, so a short write or an NFS error fails the job instead of
     leaving a corrupt "good" file.
  3. Rename into place and write a sha256sum-compatible .sha256 next to it.
  4. Prune automatic snapshots to RETENTION. Files that don't match the
     automatic name pattern (manual snapshots, e.g. *-talos2.db.zst) are
     never touched.

Restore: `zstd -d <file>` then `talosctl bootstrap --recover-from=<file.db>`
(docs/runbooks/etcd-restore.md).
"""

import datetime as dt
import hashlib
import os
import re
import sys
from compression import zstd

SRC = "/work/etcd.db"
DEST = "/nas"
LEVEL = 3
CHUNK = 4 * 1024 * 1024
# Newest N hourly, newest per day for N days, newest per month for N months.
RETENTION = {"hourly": 48, "daily": 30, "monthly": 12}
AUTO = re.compile(r"^etcd-(\d{8}T\d{4}Z)\.db\.zst$")


def log(msg):
    print(msg, flush=True)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(CHUNK):
            h.update(chunk)
    return h.hexdigest()


def store():
    size = os.path.getsize(SRC)
    if size < 1024 * 1024:
        sys.exit(f"snapshot {SRC} is only {size} bytes; refusing to store it")

    name = f"etcd-{dt.datetime.now(dt.UTC):%Y%m%dT%H%MZ}.db.zst"
    final = os.path.join(DEST, name)
    partial = os.path.join(DEST, f".{name}.partial")

    with open(SRC, "rb") as src, open(partial, "wb") as raw:
        with zstd.ZstdFile(raw, "wb", level=LEVEL) as out:
            while chunk := src.read(CHUNK):
                out.write(chunk)
        raw.flush()
        os.fsync(raw.fileno())

    digest = sha256_file(partial)  # read back over NFS
    # Decompress the read-back copy end to end: proves the frame is complete.
    with zstd.open(partial, "rb") as check:
        restored = 0
        while chunk := check.read(CHUNK):
            restored += len(chunk)
    if restored != size:
        os.remove(partial)
        sys.exit(f"read-back size {restored} != snapshot size {size}; removed {partial}")

    os.replace(partial, final)
    with open(final + ".sha256", "w") as f:
        f.write(f"{digest}  {name}\n")
    log(f"stored {name}: {size / 1e6:.0f} MB raw, "
        f"{os.path.getsize(final) / 1e6:.1f} MB compressed, sha256 {digest}")
    return name


def prune(just_written):
    snaps = []
    for entry in os.listdir(DEST):
        m = AUTO.match(entry)
        if m:
            snaps.append((dt.datetime.strptime(m.group(1), "%Y%m%dT%H%MZ"), entry))
    snaps.sort(reverse=True)  # newest first

    keep = {just_written}
    keep.update(name for _, name in snaps[: RETENTION["hourly"]])
    for fmt, limit in (("%Y-%m-%d", RETENTION["daily"]), ("%Y-%m", RETENTION["monthly"])):
        seen = []
        for when, name in snaps:  # newest first, so the first per bucket wins
            bucket = when.strftime(fmt)
            if bucket not in seen:
                seen.append(bucket)
                if len(seen) > limit:
                    break
                keep.add(name)

    removed = 0
    for _, name in snaps:
        if name in keep:
            continue
        for path in (os.path.join(DEST, name), os.path.join(DEST, name + ".sha256")):
            if os.path.exists(path):
                os.remove(path)
        removed += 1

    # Leftovers from a job that died mid-write.
    cutoff = dt.datetime.now().timestamp() - 86400
    for entry in os.listdir(DEST):
        path = os.path.join(DEST, entry)
        if entry.endswith(".partial") and os.path.getmtime(path) < cutoff:
            os.remove(path)
            log(f"removed stale {entry}")

    log(f"retention: {len(snaps) - removed} automatic snapshots kept, {removed} pruned")


if __name__ == "__main__":
    prune(store())
