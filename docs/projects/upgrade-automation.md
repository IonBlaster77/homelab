# Upgrade automation: assessed, backed-up, health-checked updates

**Status:** plan agreed 2026-12-03. Phase 1 done (#719). Phase 2 in progress.

## Goal

Make Renovate updates and image patching quicker to decide on and safer to
roll out, and get the same steps every time:

- Every update PR carries the facts needed to decide, so deciding doesn't need
  a chat session.
- Stateful apps get a backup before an update and a health check after it,
  with rollback ready.
- Low-risk updates merge themselves once the checks have earned trust.
  Everything else arrives fully assessed for a person to merge.

**Principles:**
- **Deterministic first.** Scripts and data files make the decisions. Any AI
  step is advisory: it can add a PR comment, never change a score or a merge.
- **One generic process, per-app inputs.** One set of scripts reads small
  per-app files. Adding an app means writing data, not code.
- **Portable.** Logic lives in `scripts/`. Workflow files are thin wrappers.
  Only one small script talks to the forge API (PR comments, statuses,
  labels). Moving to [Forgejo](forgejo.md) means swapping that script and the
  wrappers. Argo CD hooks and backups are forge-independent.
- **Earn trust step by step.** Every phase starts in shadow mode (reports
  only). Auto-merge is switched on per app, and there is one repo-wide kill
  switch.

## How we do it today (2026-12-03 baseline)

Per update, by hand, in a Claude session:
1. Read the changelog and issues, and compare with our values.
2. Render the chart to see which images actually change.
3. Take CNPG and Longhorn backups before migrations
   ([backup rule](../runbooks/cnpg-point-in-time-restore.md)).
4. Re-patch Copacetic images ([image patching](image-patching.md)).
5. Merge, refresh `bootstrap-apps` if the Application spec changed, wait for
   the rollout, check health, and delete the backups after a day.

On 2026-12-03, about 25 updates went through this way with no failed
upgrades. The cost is time and attention, not breakage. That is why previews
and dev environments are out of scope (see "Decided against for now").

## Phases

### Phase 1: decision facts in the PR (done)

This extends the existing `manifest-checks` workflow, which already renders
every app at base and PR, runs kubeconform and posts one sticky comment.
`scripts/ci/upgrade-review.sh` (helpers in `scripts/ci/upgrade-review/`)
adds an **Upgrade review** section at the top of that comment, with a summary
table and these facts for each changed app:

| Check | What it reports | Why |
|---|---|---|
| Images | Which container images actually change (old → new), including PostgreSQL images in CNPG `Cluster` objects | The real effect of a chart bump |
| Restarts and downtime | Workloads whose pod template changes, with strategy and replicas. Downtime is flagged for `Recreate`, a single-replica Deployment with `maxSurge: 0`, a single-replica StatefulSet, and a CNPG database (short interruption when the primary moves) | Plan the timing |
| Immutable fields | Changes Argo CD can't apply in place: workload `selector`, StatefulSet `volumeClaimTemplates`/`serviceName`/`podManagementPolicy`, non-hook Job templates, PVC class and access modes, Service `clusterIP`, `immutable: true` ConfigMaps and Secrets | The sync fails until someone recreates the object |
| Security changes | New or wider RBAC rules and bindings, privileged containers, privilege escalation, added capabilities, root user, host namespaces, hostPath volumes, new containers, ports, service account changes | Upgrades that quietly widen access |
| Values drift | For chart version bumps: our overrides on keys the new chart no longer has (silently ignored), plus defaults that changed | A renamed key passes render and kubeconform and still loses a setting |
| Patched images | A `*.patch.yaml` whose `upstreamImage` moved but whose `patched` image is still built from the old tag | Merging such a PR deploys nothing until `patch-image` is re-run (#715, Prowlarr) |
| Related PRs | Other open PRs touching the same app directories | Pairs such as the Argo CD chart and image pins (#686 and #697) |

Pluto (APIs deprecated in later Kubernetes versions) comes later.
kubeconform at the cluster's version already catches APIs removed today.

### Phase 2: vulnerability and risk context (in progress)

Added to the same upgrade review, with two more columns in the summary
table (vulns, rollback):

- **Vulnerabilities** (`upgrade-review/image-scan.sh`): Trivy, at the
  cluster's version, scans the old and new image of each change and lists
  the Critical/High findings fixed and introduced.
  - Each CVE gets CISA KEV (🔥, known exploited) and FIRST EPSS (chance of
    exploitation in the next 30 days). A KEV fix means merge now.
  - Harbor is LAN-only, so CI scans proxy-cache paths at their upstream
    registry.
  - A patched image (Harbor or its private GHCR copy) is scanned as its
    upstream, found through its `*.patch.yaml`. The review also shows that
    file's before and after counts: what patching removes.
  - A Renovate bump of a patch file's `upstreamImage` gets an old vs new
    upstream scan too.
  - At most 10 images are scanned per PR. When one image change hits several
    apps, its CVE tables are shown once, under the first.
- **Migrations** (`upgrade-review/migrations.sh`): for apps whose
  `upgrade.yaml` lists `risk.migrations`, the upstream migration paths are
  compared between the old and new release tags. The check compares content
  hashes through GitHub's API, so tags on release branches work.
  - Configured so far: Langfuse (Prisma and ClickHouse), Home Assistant
    (recorder), Grafana (sqlstore) and Synapse (storage schema).
- **Rollback cost** for each app:
  - **One-way:** migrations changed, so take a backup first and restore it
    to roll back.
  - **Revert, data stays:** the app has persistent state (PVC, StatefulSet
    volumes, CNPG) and no migration check is configured.
  - **Clean revert:** otherwise.
- **Data line for Atlas** (`upgrade-review/data.jq`, and `upstream-deps.py` for
  the hold comment): the same facts as JSON in a hidden HTML comment. Atlas
  reads it only from `github-actions[bot]`. Changing what a field means needs
  a new `v`.
- **Labels** (`upgrade-review/pr-labels.sh`): `downtime`, `migrations`,
  `kev-fix`, `new-vulns`, `immutable-change`, `values-drift`, `stale-patch`
  and `related-prs`. Only these are added or removed; Renovate's and
  people's labels are left alone. Tier labels come with the score in
  phase 5.

`upgrade.yaml` starts here with only `risk.migrations`. Phase 3 adds the
rest of the schema below to the same files.

### Phase 3: per-app check files and hooks

`upgrade.yaml` next to each app's `app.yaml`. It holds data only, is not
listed in `kustomization.yaml`, and follows the same schema for every app:

```yaml
app: langfuse
argoApp: langfuse
tier: B                  # A auto, B auto with backup and health hooks, C a person decides
autoMerge: false         # switched on per app once trusted
backup:                  # PreSync hook, once per git revision, deleted after retainHours
  cnpg: [{cluster: langfuse-db}]
  longhorn: [{pvc: data-clickhouse-0, mode: snapshot+backup}]
  retainHours: 24
rollout:
  workloads: [deployment/langfuse-web, deployment/langfuse-worker, statefulset/clickhouse]
  timeout: 10m
  stagger: []            # e.g. AdGuard: replica first, then primary
health:                  # PostSync hook, every check must pass
  - http: {url: http://langfuse-web.langfuse:3000/api/public/health, expect: 200}
  - sql: {cluster: langfuse-db, query: "select 1"}
  - pods: {selector: app.kubernetes.io/name=langfuse, maxRestarts: 0}
  - logs: {selector: app=langfuse-worker, since: 5m, forbid: [FATAL], ignore: [ECONNREFUSED]}
  - promql: {query: 'increase(langfuse_ingestion_events_total[10m])', expect: "> 0"}
risk:
  migrations: {paths: [packages/shared/prisma/migrations]}
  notes: "ClickHouse restart drops worker connections for ~15s, which is expected"
```

Check types are small fixed scripts: `http` (optional Host header), `sql`
(through the CNPG `-rw` service), `dns` (N probes against an IP, at most X
failures), `pods`, `logs` (Loki), `promql` and `exec` (escape hatch).

- **PreSync hook:** takes the CNPG `Backup` and the Longhorn Snapshot and
  Backup, tagged with the git revision, and blocks the sync until they finish.
  They are deleted after `retainHours`, so nobody has to remember the
  cleanup.
- **PostSync hook:** runs the health checks. On failure the sync is marked
  failed, a Matrix alert goes out, a revert PR opens, and the result is posted
  back to the PR.
- **First apps:** Langfuse, AdGuard, Homepage and Music Assistant. Drafted
  from what the 2026-12-03 upgrades showed, reviewed by Krishna.

### Phase 4: patched images without hand work

- When Renovate bumps `upstreamImage` in a `*.patch.yaml`, a workflow runs
  `patch-image`, verifies the result and commits the new `patched` digest and
  `.txt` files to the same PR.
- A weekly re-patch covers images with no upstream release but new OS fixes.
- Needs a GitHub token in the cluster. Forgejo removes this need, because its
  runner sits in the cluster.

### Phase 5: score, tiers and auto-merge

- **Score:** calculated by a formula that shows its working. Start at 100 and
  subtract points for:
  - a major bump
  - migrations
  - new Critical/High findings
  - a release under 3 days old
  - immutable field changes
  - security changes
  - values drift
  - a stateful app with no backup section
  - no health checks
  - manual sync
- **Tiers:**
  - **A:** stateless, patch or digest bump, score ≥ 85, no new Critical/High. Auto-merges.
  - **B:** stateful patch bump with backup and health hooks. Auto-merges, with the hooks.
  - **C:** Argo CD, Cilium, Harbor, Longhorn, CNPG, CoreDNS, DNS, majors and
    migrations. A person merges, with the assessment in hand.
- **Order:** shadow mode, then tier A, then tier B app by app.
- **Renovate:** `minimumReleaseAge` of 3 days, platform auto-merge on required
  checks, and a weekly schedule. KEV fixes bypass the schedule.
- **Kill switch:** one repo setting that stops every auto-merge.
- **Monthly CNPG restore test:** restore the latest barman backup into a
  throwaway cluster, run checks, delete it. This proves the backups that tier
  B relies on.

### Later or optional

- **AI changelog summary:** advisory comment only. Uses the `claude` CLI in a
  plain step, not a GitHub-only action. Needs an Anthropic API key secret.
- **Self-hosted Renovate** as a CronJob in the cluster. Needed for Forgejo,
  and it can reach Harbor.
- **Kyverno validation policies** (already on the
  [vulnerability scanning](vulnerability-scanning.md) roadmap). Run the same
  policies in CI with the `kyverno` CLI against rendered manifests.
- **Pluto** for future API deprecations.

## Decided against for now

- **Per-PR preview environments** (`<app>-dev.jupitertech.net`). Apps with
  side effects make them expensive to isolate: Home Assistant controls real
  devices, Hermes shares a Matrix account, the arr apps share the media
  library. Upgrades rarely fail, and rollback is cheap. Revisit if failures
  start slipping past the health checks, or once a second Talos cluster
  exists, which would also cover infra upgrades. The `*.jupitertech.net`
  wildcard covers one level only, so `dev.app.` names would need a new
  certificate.
- **AI as the merge gate.** Never. See "Principles".
- **Kyverno mutation.** It breaks "git shows what runs". Use validation only.

## Needs Krishna

| What | Needed for |
|---|---|
| Branch protection / ruleset with required checks (the token lacks Administration) | Phase 5 auto-merge |
| GitHub token for in-cluster workflows | Phase 3 revert PRs, Phase 4 re-patch commits |
| Anthropic API key secret | Optional AI summary only |

## Log

- 2026-12-03: plan agreed. Phase 1 built on branch `feat/upgrade-review`.
  Tested locally against #686, #697, #609 and #715, plus a synthetic case
  for immutable fields, security changes and lost overrides. Merged as #719.
- 2026-12-03: Phase 2 started on branch `feat/upgrade-review-phase2`.
