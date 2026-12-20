# ClickHouse upgrades

ClickHouse is Langfuse's trace store: one `clickhouse` StatefulSet pod in
`langfuse` on a 20Gi `longhorn-ssd` volume (hourly NAS backups, `default`
recurring-job group). Times are Adelaide time.

**Policy: LTS lines only** (the .3 and .8 releases, about a year of support
each; regular monthly releases get about three months). Renovate only
offers LTS versions (`allowedVersions` in renovate.json, since 2026-12-20):
patches on our line as normal PRs, and the next LTS line as a draft
`needs-planning` PR. Regular releases get no PR. Before that, each one
raised a draft we closed (#583, #609, #758, #858, #1090), because closing a
Renovate PR only skips that one build. Plan each new LTS line here.

## 26.8 → 26.11 (Renovate #858): skip, wait for 27.3 LTS

**Assessed 2026-12-19.** There is no reason to leave LTS:

- **No security gain.** 26.8.69.10 (the newest 26.8 patch, which we run)
  and 26.11.24.18 both scan at 0 fixable Critical/High (Trivy 0.77.0).
- **No feature Langfuse needs.** Langfuse v4 needs ≥ 25.12. Langfuse's own
  `docker-compose.yml` pins **26.3** LTS, an older line than ours, and that
  is the version they test against.
- **It costs support time.** 26.8 is supported until 27.8 is released
  (about August 2027). 26.11 drops out of support when 27.2 is released
  (about February 2027). Staying on 26.11 then means following each monthly
  release until 27.3.
- **Lots of change for nothing.** 26.9–26.11 list about 100
  backward-incompatible changes.

**Next step:** close #858. When 27.3 LTS is out (about March 2027) and has a
few patch releases, plan 26.8 → 27.3 with the procedure below. That jump
includes everything listed for 26.9–26.11 plus 26.12–27.3.

### What 26.9–26.11 change that touches us

These carry over to the 27.3 upgrade. The query numbers are from the 7 days
of `system.query_log` we keep: 13,107 Langfuse queries up to 2026-12-19, no
errors.

| Release | Change | Effect here |
|---|---|---|
| 26.9 | The analyzer can't be disabled; `enable_analyzer=0` is rejected | Langfuse never sets it (0 queries) |
| 26.9 | Default compression is `ZSTD(3)` for new parts ≥ 100 MB and for client/server traffic | Our parts are far smaller. Older servers read ZSTD, so a downgrade is unaffected |
| 26.9 | `system.query_log` `interface`/`http_method` become `Enum8` | The system log table gets a new schema: the server renames the old one (`query_log_0`) and creates a new one. Our 7-day TTL doesn't apply to the renamed table, so drop it once the upgrade is settled |
| 26.10 | **The Docker image's `config.xml` sets `seccomp` to `trap`**: ClickHouse installs its own system-call filter at startup | Our pod runs under `RuntimeDefault` seccomp with `allowPrivilegeEscalation: false`. Adding a filter on top is allowed, but **the rehearsal must prove the server starts**. Fallback: set `<seccomp>log</seccomp>` in `configmap-clickhouse.yaml` |
| 26.10 | `arrayCount` returns UInt64. `length(arrayFilter())` is rewritten to it | Langfuse doesn't call `arrayCount`. `length()` already returned UInt64 |
| 26.10 | `skip_unavailable_shards` reads fail when every shard is skipped | Langfuse sets it on 617 queries, but there are no Distributed/Remote tables (single node), so it doesn't apply |
| 26.10 | `system.metric_log` gets a new schema | We don't create `metric_log` (`remove="1"`) |
| 26.10 | `system_tables.*` is the new uniform config for system logs | Our per-table `<query_log replace="1">` blocks should keep working. Check the startup log for config warnings |
| 26.11 | `toStartOfInterval` returns its argument's type (e.g. DateTime64 instead of DateTime) | Langfuse uses `toStartOfHour` (617) and `toStartOfMinute` (746), not `toStartOfInterval`. Recheck on newer Langfuse versions. Fallback: `to_start_of_interval_preserves_argument_type = 0` in the `langfuse` user's profile |
| 26.11 | Reading the schema columns of `system.tables` needs `SHOW COLUMNS` | `langfuse` has `SHOW` (which includes `SHOW COLUMNS`) on `default`, where all its tables are |
| 26.11 | `KILL QUERY` with no match throws | Langfuse doesn't use it |

## Procedure for a release-line upgrade (use for 27.3)

### 1. Assess

- Read the "Backward Incompatible Change" section of every release between
  the two lines:
  [CHANGELOG.md](https://github.com/ClickHouse/ClickHouse/blob/master/CHANGELOG.md)
  (one section per release; LTS releases are marked).
- Profile what Langfuse sends:

  ```bash
  ch() { kubectl -n langfuse exec clickhouse-0 -c clickhouse -- clickhouse-client -q "$1"; }
  # settings Langfuse passes
  ch "SELECT k, count() FROM system.query_log ARRAY JOIN mapKeys(Settings) AS k WHERE user='langfuse' AND type='QueryFinish' GROUP BY k ORDER BY 2 DESC"
  # functions it calls (compare with the functions named in the changelog)
  ch "SELECT f, count() FROM system.query_log ARRAY JOIN used_functions AS f WHERE user='langfuse' AND type='QueryFinish' GROUP BY f ORDER BY 2 DESC"
  # errors (should be none before you start)
  ch "SELECT exception_code, any(exception), count() FROM system.query_log WHERE user='langfuse' AND type!='QueryFinish' AND type!='QueryStart' GROUP BY 1"
  ```

- Check which ClickHouse Langfuse's `docker-compose.yml` pins, and its
  release notes for a minimum version.
- Scan the current and the target image.

### 2. Rehearse on a copy (no impact, ~20 min)

The data is small (~100 MiB of tables, ~150 MiB on disk in 2026-12), so a
copy restores in a minute or two. Use the same method as the RustFS
rehearsal (`rustfs-upgrade.md`, Step 0):

- a scratch namespace;
- a temporary Longhorn node tag and StorageClass pinned to a worker's NVMe;
- a `VolumeSnapshotContent` with `bak://<volume>/<backup>` and
  **`deletionPolicy: Retain`**;
- a 20Gi PVC from it.

Then:

1. Run the target image with the StatefulSet's securityContext and
   `configmap-clickhouse.yaml`, plus a throwaway `users.d` with a
   rehearsal password. Check:
   - the server starts (seccomp);
   - the startup log has no errors or config warnings;
   - `SELECT version()`;
   - all tables attach (`SELECT database, name, engine FROM system.tables
     WHERE database='default'`);
   - `CHECK TABLE` on `events_full`, `events_core` and `billable_events`;
   - `schema_migrations` is intact.
2. Replay a sample of Langfuse's recent queries on the copy. Take the
   distinct `normalized_query_hash` from `system.query_log`. Queries with
   `{param:Type}` placeholders need their parameters, so skip those. Compare
   the results with the same queries on the old image.
3. Insert a row the way Langfuse does (async insert into `events_full`),
   and read it back with `FINAL`.
4. **Downgrade test:** start the old image on the same volume and repeat
   the checks. If it reads the data, rollback is an image revert.
5. Clean up. Check that the NAS backup is still `Completed`.

### 3. Upgrade

1. Pre-checks:
   - Langfuse web and worker are healthy;
   - no ClickHouse errors in `query_log`;
   - the volume is healthy and the newest hourly backup is `Completed`.
2. Take a Longhorn snapshot of the volume:
   `clickhouse-data-pre-<version>-<yyyymmdd>`.
3. Pre-pull the image on the pod's node (watch etcd if it's a control
   plane).
4. Merge. The StatefulSet has one replica, so ClickHouse is down while the
   pod restarts, usually under a minute. Langfuse queues ingestion through
   Redis and S3 and retries, so traces arrive late, not lost. The UI errors
   in the meantime.
5. Verify:
   - `SELECT version()`;
   - the startup log;
   - the Langfuse UI lists traces and the dashboards load;
   - the worker log has no ClickHouse errors;
   - a new trace from Hermes or Claude Code shows up;
   - `query_log` has no errors after 30 minutes;
   - pod memory against the 3Gi limit.
6. Drop the renamed old system log tables (`query_log_0`, `part_log_0`, …)
   once you no longer need them.

### Rollback

- Revert the image. The rehearsal's downgrade test shows whether the old
  version reads the data.
- If it doesn't: scale the StatefulSet to 0, revert the volume to the
  snapshot, and scale back up. Traces ingested after the snapshot are lost,
  which is acceptable here (traces are useful, not critical).
