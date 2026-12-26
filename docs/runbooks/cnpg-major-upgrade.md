# CNPG Postgres major upgrade (e.g. 18 → 19)

Upgrade a CloudNativePG cluster to a new PostgreSQL major version in place.
CNPG (1.26+) does it when `imageName` asks for a higher major: it stops the
cluster, runs `pg_upgrade` in a Job against the primary's volume, starts the
primary on the new major, and builds the replicas again from scratch.
**Piloted on kea-db, 18.7 → 19.0, 2026-11-21**; also used for prowlarr-db,
radarr-db and sonarr-db, 17.12 → 18.7, 2026-11-28 (both at the bottom).

Related: [`cnpg-point-in-time-restore.md`](cnpg-point-in-time-restore.md),
[`cnpg-barman-cloud`](../../kubernetes/platform/databases/cnpg-barman-cloud/README.md),
CNPG docs: [PostgreSQL upgrades](https://cloudnative-pg.io/docs/1.30/postgres_upgrades).

| | |
|---|---|
| Downtime | ~3.5 min on kea-db (11 MB): 3 min shutdown wait + ~40 s `pg_upgrade`. With the app stopped first (step 3) the primary is back in ~1.5 min (Servarr clusters, 2026-11-28) |
| Total until 2/2 ready | 2.5–5 min (replica rebuilt from scratch afterwards; it grows with database size) |
| Rollback | Before the new major starts: revert `imageName`. After: restore the pre-upgrade backup into a new cluster on the old major |
| Point-in-time recovery | **Never across the upgrade.** Backups from before can only restore to before |

## Why the backup path must change

`pg_upgrade` gives the database a **new system identifier**. The Barman
Cloud plugin refuses to archive a different system into a path that already
holds one, so WAL archiving (and with it the replica rebuild and every
backup) would stop. Move the archive to a new, empty path **in the same
commit** as `imageName`.

Keep it under the cluster's existing prefix, `s3://cnpg/<cluster>/`: the
cluster's RustFS key (made by `restructure-tools/rustfs-cnpg-provision.sh`)
can only write there, so a new top-level name would need a new policy. The
layout used here:

| | ObjectStore | destinationPath | serverName | Holds |
|---|---|---|---|---|
| Before | `<cluster>-backup` | `s3://cnpg/` | `<cluster>` | old-major history (`s3://cnpg/<cluster>/base`, `wals`) |
| After | `<cluster>-backup-pg<N>` (new file) | `s3://cnpg/<cluster>/` | `pg<N>` | new major (`s3://cnpg/<cluster>/pg<N>/`) |

The old store stays (comment it as history). Its `retentionPolicy` no longer
prunes anything once no cluster archives to it; delete old backups by hand
when they're no longer wanted.

## 1. Before: check the app and the database

- **The app supports the new major.** Check its docs or release notes.
  Extensions must exist for the new major in the image (VectorChord, for
  example, ships per-major images). Kea only uses `plpgsql`.
- **Prefer x.1 or later** for databases that matter. The pilot used 19.0
  because Kea isn't in use yet. 19.1 is due 2027-02-11.
- **CNPG image exists:** `ghcr.io/cloudnative-pg/postgresql:<N>.<m>-system-trixie`.
- Cluster healthy, archiving working:

  ```bash
  kubectl -n <ns> get cluster <cluster> -o jsonpath='{.status.phase}{"\n"}{range .status.conditions[*]}{.type}={.status}{"\n"}{end}'
  kubectl -n <ns> exec <primary> -c postgres -- psql -U postgres -Atc 'select version()'
  kubectl -n <ns> exec <primary> -c postgres -- psql -U postgres -d <db> -Atc 'select extname, extversion from pg_extension'
  ```

- If the cluster runs 17.0–17.5: upgrade to 17.6+ first (CNPG docs: slot
  bug), or set `max_slot_wal_keep_size: -1` for the upgrade.

## 2. Take a pre-upgrade base backup

The rollback point. Recovery from it lands on the **old** major.

```yaml
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  name: <cluster>-pre-pg<N>
  namespace: <ns>
spec:
  cluster:
    name: <cluster>
  method: plugin
  pluginConfiguration:
    name: barman-cloud.cloudnative-pg.io
```

`kubectl create -f` it and wait for `phase: completed` (`kubectl -n <ns> get
backups.postgresql.cnpg.io`; always the full name, it collides with
Longhorn's `backups`).

## 3. Optional: shorten the downtime

- **Stop the app first** (scale it to 0 through Git). CNPG's shutdown tries a
  smart shutdown and waits up to `smartShutdownTimeout` (180 s) for clients
  to disconnect; on kea-db that was the whole first 3 minutes.
- **Pre-pull the new image** on the primary's node (`talosctl -n <node> image
  pull ghcr.io/cloudnative-pg/postgresql:<tag>`): the pull was 20 s of the
  pilot's downtime, more for bigger images.

## 4. Commit the upgrade (one commit)

In the cluster's folder:

1. `database.yaml` / `cluster-*.yaml`: `imageName` → the new major's image.
2. Same file, `plugins[0].parameters`: `barmanObjectName: <cluster>-backup-pg<N>`,
   `serverName: pg<N>`.
3. New `objectstore-<cluster>-pg<N>.yaml`: a copy of the old ObjectStore with
   the new name and `destinationPath: s3://cnpg/<cluster>/`. Add it to
   `kustomization.yaml`.
4. Old ObjectStore: header comment saying it's the old-major history.

Renovate never offers Postgres majors (the CNPG rule in `renovate.json`), so
this is always a manual change. Minor updates of both majors keep coming in
the grouped PR afterwards.

Push, then sync the app and watch:

```bash
kubectl -n <ns> get cluster <cluster> -w     # phase: Upgrading Postgres major version -> healthy
kubectl -n <ns> get pods -l cnpg.io/cluster=<cluster> -w
```

Expect, in order: both instances stop → a `<primary>-major-upgrade` Job pod
(an early `Multi-Attach error` event for a few seconds is normal while the
volume moves) → primary starts on the new major → `<cluster>-<n>-join` Job →
a new replica with a **new PVC** (the old replica's volume is deleted, not
upgraded) → `Cluster in healthy state`.

**If the upgrade Job fails:** revert `imageName` (and the plugin parameters)
in Git and sync. CNPG deletes the failed Job and starts the old major again.

## 5. After

1. **Base backup on the new major**, at once (same YAML as step 2, named
   `<cluster>-post-pg<N>`). Then check the new store has a recovery window:
   `kubectl -n <ns> get objectstores.barmancloud.cnpg.io <cluster>-backup-pg<N> -o jsonpath='{.status.serverRecoveryWindow}'`.
2. **Statistics:** before 18, `pg_upgrade` didn't carry planner statistics
   over; from 18 it keeps them (not extended statistics). Run an analyze
   either way, it's cheap:
   `kubectl -n <ns> exec <primary> -c postgres -- vacuumdb -U postgres --all --analyze-only`
3. **Checks:** `select version()`; conditions all True (`ContinuousArchiving`
   especially); `pg_stat_replication` shows the replica streaming; managed
   roles and grants still work; the app reconnected and its logs are clean.
4. Scale the app back up if you stopped it.
5. The daily `ScheduledBackup` needs no change: it follows the cluster's
   plugin configuration.

## Plan: 18 → 19 for the remaining clusters (Renovate #590)

**Planned 2026-12-19. All waves done: wave 1 the same evening, waves 2 and 3 (except harbor-db) 2026-12-21/22, harbor-db and wave 4 on 2026-12-26** (results at the bottom). #590 changes only `imageName` in 17
cluster files. Merged as it is, it would stop WAL archiving on every cluster
(new system identifier, same archive path, see above). So it is done
cluster by cluster with the commit from step 4, in waves, and #590 is closed
when the last wave lands.

### Facts (2026-12-19)

- **Operator** 1.30.2 and Barman Cloud plugin v0.16.0 already ran kea-db's
  upgrade to 19. The CNPG chart bump (#856) is independent: don't do it on
  the same day.
- **Images:** only `19.0-standard-trixie` exists (220 MB). PostgreSQL 19.0
  came out 2026-11-19. **19.1 is due 2027-02-11** (the next regular minor
  release), with the CNPG image a few days later.
- **The databases are small:** 10 MB to 274 MB each, so `pg_upgrade` takes
  seconds and the downtime is mostly CNPG stopping and starting instances.
- **Nothing in 19's incompatibility list hits these clusters.** Checked on
  every primary:
  - no custom `postgresql.parameters`, so nothing for `io_workers` (removed
    in 19) or `max_locks_per_transaction` (now counted differently);
  - every database uses libc with C collation, so the pg_trgm,
    fuzzystrmatch and full-text locale-provider change doesn't apply;
  - no MD5 passwords (19 warns on every MD5 login);
  - no btree_gist (`pg_upgrade` refuses its inet/cidr indexes);
  - the only role setting is authentik's `jit=off`, which is now the
    default anyway.
- **Extensions:** `pg_trgm` (matrix's `mas`, paperclip, streamystats),
  `fuzzystrmatch` (paperclip), `uuid-ossp` and **pgvector 0.8.7**
  (streamystats). The 19.0 image has all of them, pgvector at the same
  0.8.7.
- **What the apps document:**
  - Nextcloud lists 19 as supported, in the manual for its next major
    version.
  - Langfuse (≥15), Forgejo (≥14), Home Assistant (≥12) and Grafana (≥12)
    state a minimum only. Synapse follows upstream's support lifecycle.
  - Harbor and authentik don't say.
  - **The Servarr wiki says "PostgreSQL 14 through 18"**, the only explicit
    ceiling.
  - None documents a startup version check. arr-dashboard has one (below),
    so the waves start with apps where a failure costs little.
- **Not in this plan:**
  - **`arr-dashboard-db`** (18.7) has had no connections since 2026-11-28:
    it was the rollback for the move to `arr-dashboard-pg17`. **Retired
    2026-12-26**; its archive is kept for now. The plan was: retire it
    instead of upgrading it: delete the cluster, its ObjectStore and its
    files, then its archive path once the app has been fine on 17 for a
    while.
  - **`arr-dashboard-pg17`** stays on 17 until arr-dashboard's startup
    schema check handles the NOT NULL constraints that 18 and later record
    (see its cluster file).

### RustFS space: the constraint that sets the pace

After an upgrade the old path stops being pruned (nothing archives to it),
while the new path fills back to its steady size over 14 days. What each old
path held on 2026-12-19, current objects only:

| Cluster | Old path | | Cluster | Old path |
|---|---|---|---|---|
| atlas-db | **10.6 GiB** | | nextcloud-db | 360 MiB |
| streamystats-db | **5.9 GiB** | | harbor-db | 326 MiB |
| authentik-db | 2.7 GiB | | bazarr-db | 303 MiB |
| matrix-db | 1.8 GiB | | home-assistant-db | 265 MiB |
| sonarr-db (`pg18/`) | 795 MiB | | grafana-db | 176 MiB |
| radarr-db (`pg18/`) | 365 MiB | | langfuse-db | 98 MiB |
| prowlarr-db (`pg18/`) | 285 MiB | | paperclip-db, forgejo-db, seerr-db | 71–85 MiB each |

That's about 23 GiB in total. Upgrading everything at once would push the
RustFS volume (70Gi, 51% used) past 80%: the 2026-12-09 WAL outage was
RustFS filling up. So:

- **Before each wave:** the RustFS volume is below 60%.
- **7 days after a cluster's upgrade** (3 days for atlas-db and
  streamystats-db), delete its old-major path. By then the new path has
  base backups, and nobody will restore to before the upgrade. The bucket
  is versioned, so the space comes back 3 days after the delete
  (noncurrent expiry).
- **Due:** streamystats-db's old path (5.9 GiB) from 2026-12-22,
  langfuse-db's (98 MiB) from 2026-12-26.
- Leftovers to delete now, from earlier upgrades:
  - the pre-pg18 paths of prowlarr-db, radarr-db and sonarr-db
    (20–45 MiB each);
  - kea-db's pre-pg19 path (71 MiB);
  - arr-dashboard-db's with its retirement.

### No rehearsal

Decided 2026-12-19. Unlike RustFS or Longhorn, each cluster serves one app,
and the databases are small. A rehearsal on a restored copy would only prove
that `pg_upgrade` works, and a failed `pg_upgrade` already rolls back
cleanly: revert the commit, and CNPG deletes the failed Job and starts the
old major again (step 4). What can actually break is the app on 19, and
only the real app shows that. The order of the waves handles it: cheap apps
first.

What replaces the rehearsal:

- the pre-upgrade backup (step 2), every time;
- checking the app straight after the upgrade, not the next day;
- **fail forward by default:** fix the app or its settings on 19;
- **roll back** (below) only if the app can't be fixed the same evening.

### Waves

| Wave | When | Clusters, in order | Why here |
|---|---|---|---|
| 0 | done 2026-11-21 | kea-db | Pilot (Kea not in use yet) |
| 1 | **done 2026-12-19**, on 19.0 | langfuse-db, streamystats-db | Losing a day of either is cheap. streamystats exercises pgvector and the second-largest archive. Langfuse is a Prisma app like arr-dashboard |
| 2 | **done 2026-12-21**, on 19.0 (brought forward) | seerr-db, bazarr-db, paperclip-db, then prowlarr-db, radarr-db, sonarr-db | The media apps, then the Servarr trio, one at a time with the app stopped as on 2026-11-28. Check the Servarr wiki again first: if it still says "through 18", go ahead anyway (17 → 18 had the same gap) and watch each app's log |
| 3 | **done 2026-12-22, harbor-db 2026-12-26**, on 19.0 (brought forward) | home-assistant-db, grafana-db, forgejo-db, nextcloud-db, harbor-db | Infrastructure apps, one per evening. Nextcloud: maintenance mode on first. Harbor: pulls through the Harbor mirror may fail for ~2 minutes, so pick a time with no rollouts |
| 4 | **done 2026-12-26**, on 19.0 (brought forward) | matrix-db, atlas-db, authentik-db | The biggest and the most connected. authentik last: nothing can sign in through SSO for ~2 minutes, so first list the apps that sign in only through authentik and check their local admin logins. atlas-db's old path (10.6 GiB) is deleted after 3 days |

Each cluster follows steps 1–5 above:
1. Pre-upgrade backup.
2. Stop the app through Git where it helps.
3. Pre-pull the 19.x image on the primary's node and the replica's node.
   Six instances run on talos1, a control plane, so pull there alone and
   watch etcd.
4. One commit per cluster (image, plugin parameters, new ObjectStore).
5. Post-upgrade backup, `vacuumdb --analyze-only`, and the app checks.
   (Since 18, `pg_upgrade` keeps the planner statistics; the analyze is a
   cheap safety net.)

Not 1:30–4:30am: the scheduled base backups run 1:30–4:15am, one cluster
every 10 minutes. Evenings, with someone around. Not the same day as the
Longhorn or CNPG chart upgrades.

### Rollback

- **`pg_upgrade` fails:** the new major never started, so revert the commit.
- **The app breaks on 19 and can't be fixed the same evening:** restore the
  pre-upgrade backup into a new cluster on 18 and point the app at it.
  Anything written since the upgrade is lost, so decide the same evening.
  Afterwards it's a fail-forward problem: the data has moved on, and
  restoring it again costs more than fixing the app.
- Record what broke and the fix in the wave's notes, so the next clusters
  get it up front.

## Pilot: kea-db, 18.7 → 19.0 (2026-11-21)

11 MB, 2 instances, only `plpgsql`, Kea 3.2.1 connected. Commit `882d6393`.

| UTC | |
|---|---|
| 08:29:05–08:29:13 | Pre-upgrade backup `kea-db-pre-pg19` (8 s) |
| 08:30:31 | Sync; both instances told to stop |
| 08:33:33 | Shutdown done (180 s smart-shutdown wait: Kea held its connection); upgrade Job created; Multi-Attach for 13 s |
| 08:33:55–08:34:15 | Pulling the 19.0 image (20 s) |
| 08:34:15–08:34:57 | `pg_upgrade` (42 s) |
| 08:35:05 | Primary up on 19.0 |
| 08:35:09–08:36:40 | New replica: new PVC, join Job, streaming |
| 08:36:40 | `Cluster in healthy state`, 2/2 |
| 08:37:08–08:37:16 | Post-upgrade backup `kea-db-post-pg19`, in `s3://cnpg/kea-db/pg19/` |

Results: `PostgreSQL 19.0`; Kea schema 34.0 untouched; `grafana_ro` grants
intact (the PostSync grants Job re-ran fine); Kea restarted once while the
database was down and reconnected on its own, no errors since; archiving
`True` into the new store.

## Servarr clusters: prowlarr-db, radarr-db, sonarr-db, 17.12 → 18.7 (2026-11-28)

They went onto Postgres 17 for the SQLite → Postgres migration (the Servarr
wiki documents that only for Postgres < 18) and were moved to 18 the same
day. Each holds two databases (`<app>-main`, `<app>-log`); `pg_upgrade`
moves both at once. Only `plpgsql` installed. Done one at a time, each with
the app stopped through Git first (step 3) and the 18.7 image pre-pulled.

| Cluster | Size | Sync → `pg_upgrade` done | Primary up | 2/2 healthy |
|---|---|---|---|---|
| prowlarr-db | 44 MB | 79 s | 118 s | 197 s |
| radarr-db | 26 MB | 79 s | 96 s | 174 s |
| sonarr-db | 63 MB | 69 s | 81 s | 142 s |

No smart-shutdown wait this time (the app was already stopped), so the
first ~12 s is just CNPG stopping the instances; `pg_upgrade` itself took
~40 s each. Pre and post backups (`<app>-db-pre-pg18`, `-post-pg18`) took
seconds; the new store is `s3://cnpg/<app>-db/pg18/`. After: `vacuumdb
--all --analyze-only`, both databases still owned by the app user, replica
streaming as the quorum member, each app reported `Postgres 18.7` and wrote
new rows within minutes.

Events seen and harmless: a `FailedAttachVolume ... waiting for the volume
to fully detach` retry while the primary's volume moved to the upgrade Job,
and Kyverno audit `PolicyViolation` events for the Barman sidecar.

## Wave 1: langfuse-db, streamystats-db, 18.7 → 19.0 (2026-12-19)

No rehearsal (see the plan). One at a time, with the apps left running. Each
got a pre-upgrade backup and the 19.0 image pre-pulled on both instances'
nodes. PRs #1059 and #1060.

| Cluster | Size | Merge → `pg_upgrade` starts | `pg_upgrade` | Primary up | 2/2 healthy |
|---|---|---|---|---|---|
| langfuse-db | 19 MB | 3 min 11 s (smart-shutdown wait) | 39 s | 4 min 26 s | 6 min 1 s |
| streamystats-db | 94 MB | 3 min 15 s (smart-shutdown wait) | 39 s | 4 min 15 s | 5 min 51 s |

Checks after each:
- `PostgreSQL 19.0`;
- all conditions True, `ContinuousArchiving` into `pg19/`;
- the replica streaming as quorum;
- the post-upgrade backup completed;
- `vacuumdb --analyze-only`.

What the apps did:
- **Langfuse:** the web side logged 3 dropped connections at shutdown and
  its database-backed health check returned 200 afterwards. The worker
  exited cleanly (exit 0) while the database was down and was restarted,
  with no errors after the primary came back.
- **streamystats:** the job-server logged `db-recovered` 9 s after the
  primary came back. pgvector 0.8.7 and the HNSW index
  `items_embedding_idx` came through valid, and a similarity query uses
  the index.

**The 3-minute smart-shutdown wait** is the apps holding connections.
Stopping the app first (step 3) removes it; with the app left running the
database is down ~4.5 min.

**Found: the image tag moves.** `19.0-standard-trixie` was rebuilt during
the evening:
- Before: `sha256:1bc76135…`, with pgvector 0.8.7.
- After: `sha256:9955fe9f…`, which ships **pgvector 1.0.0**.

Nodes that already had the tag kept the old build. talos1 pulled fresh, so
streamystats-db's new replica runs the new build and its primary the old
one. The installed extension is still 0.8.7, so a failover would run
1.0.0 code against 0.8.7 definitions. That is pgvector's normal in-place
upgrade path, but the builds should match. Every cluster's `imageName` is
a tag, so instances can drift onto different builds whenever CNPG
rebuilds one. Pinning by digest (`<tag>@sha256:…`) would stop that.


## Waves 2 and 3: 10 clusters, 18.7 → 19.0 (2026-12-21/22)

Brought forward from "after 19.1" by the user, to share one evening of
database restarts with the #1064 digest refresh. harbor-db was left out
(still 18.7, with wave 4's matrix-db, atlas-db and authentik-db).
PRs #1140–#1149, all on the newest 19.0 build (`sha256:3cf030e4…`), so these
clusters needed no separate #1064 roll.

How it ran:
- Pre-upgrade backups for all 10 first (`<cluster>-pre-pg19`, all done in
  under a minute).
- The 19.0 and new 18.7/17.12 images pre-pulled on every node. The control
  plane pulls (~220 MB each) again caused 3 etcd leader elections (fsync p99
  up to ~0.9 s), with no pod restarts.
- Apps left running, except Nextcloud (maintenance mode on, then off).
- seerr-db alone as the canary, then pairs (bazarr+paperclip,
  prowlarr+radarr), then sonarr-db and wave 3 one at a time.
- After each: post-upgrade backup into `pg19/`, `vacuumdb --analyze-only`,
  replica streaming as quorum, database owners unchanged, app check.

Times are seconds after the merge (ACDT, 23:31–00:20):

| Cluster | `pg_upgrade` starts | Primary up | 2/2 healthy | Database down |
|---|---|---|---|---|
| seerr-db | 26 | 106 | 211 | ~80 s |
| bazarr-db | 27 | 113 | 216 | ~86 s |
| paperclip-db | 21 | 80 | 203 | ~59 s (app scaled to 0) |
| prowlarr-db | 27 | 111 | 196 | ~84 s |
| radarr-db | 21 | 106 | 206 | ~85 s |
| sonarr-db | 26 | 296 | 417 | ~4.5 min |
| home-assistant-db | 16 | 271 | 350 | ~4.3 min |
| grafana-db | 53 | 292 | 440 | ~4 min |
| forgejo-db | 22 | 275 | 412 | ~4.2 min |
| nextcloud-db | 16 | 90 | 222 | ~74 s (maintenance mode) |

**The smart-shutdown wait decides the downtime.** Apps that keep idle
connections open (Sonarr, Home Assistant's recorder, Grafana, Forgejo) add the
full 180 s `smartShutdownTimeout`; seerr, bazarr, prowlarr and radarr didn't,
and Nextcloud in maintenance mode didn't either. For wave 4, stop the app or
use a maintenance mode first.

What the apps did: every app logged connection errors only while its database
was down and reconnected by itself (Prowlarr/Sonarr task errors, Home
Assistant recorder `OperationalError`s, a Grafana burst as the replica was
recreated). Servarr apps report the database version they saw at startup
(Radarr still said 18.7 until its next restart). **Nextcloud 35 shows a setup
warning: "PostgreSQL >=14 and <=18 is suggested"** (and the serverinfo
database check counts it). It runs fine; the warning goes away with a
Nextcloud release that lists 19.

RustFS: 48% before, 49% after. Delete the old Postgres 18 paths from
2026-12-28 (7 days): seerr, bazarr, paperclip, prowlarr/radarr/sonarr
(`pg18/`), home-assistant, grafana, forgejo, nextcloud.

#1064 for the other 9 clusters (harbor, matrix, atlas, authentik, kea,
langfuse, streamystats, arr-dashboard-db, arr-dashboard-pg17) the same night,
00:23–00:35, by pause-and-merge: `cnpg.io/reconciliationLoop=disabled` on
the 9, merge (no pod restarted while paused), then un-pause in groups
(arr-dashboard ×2 + langfuse + streamystats; kea + atlas; matrix; harbor;
authentik last). Each cluster: one switchover, healthy in 71–125 s; apps
logged errors only during their switchover second(s); arr-dashboard
restarted itself once as usual.

## Wave 4 and harbor-db: 18.7 → 19.0 (2026-12-26)

Brought forward from "after 19.1" by the user. PRs #1312–#1315, one at a
time, 12:57–13:30 ACDT, on the same 19.0 build as the other 13
(`sha256:3cf030e4…`). Apps left running. Pre-upgrade backups for all four
first, each checked for its final WAL segment. The image was pre-pulled on
talos3 (the only node with one of these primaries that lacked it): no etcd
leader change.

Seconds after the merge:

| Cluster | Instances stop | Primary up | 2/2 healthy | Database down |
|---|---|---|---|---|
| matrix-db | 51 | 325 | 446 | ~4.5 min |
| atlas-db | ~15 | 93 | 154 | ~1.3 min |
| harbor-db | 18 | 355 | 448 | ~5.6 min |
| authentik-db | 15 | 295 | 442 | ~4.7 min |

- As in waves 2 and 3, idle connections cost the 180 s smart-shutdown wait
  (Synapse, Harbor, authentik). The Atlas collector holds none between runs.
- matrix-authentication-service restarted itself until the database was back;
  everything else reconnected without a restart.
- Checked after each: post-upgrade backup in `pg19/`, analyze, replica
  streaming as quorum, owners unchanged. Harbor: a full image pull and an
  upstream lookup. authentik: the login flow and all five apps' OpenID
  endpoints.

RustFS: 45% after. Delete the old Postgres 18 paths: atlas-db (10.6 GiB) from
2026-12-29, matrix-db, harbor-db and authentik-db from 2027-01-02.

The unused `arr-dashboard-db` (18.7) was retired the same day, so no cluster is
on 18 any more. `arr-dashboard-pg17` stays on 17.
