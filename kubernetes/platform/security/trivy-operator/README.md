# Trivy Operator

Scans everything running in the cluster for known vulnerabilities, and keeps
doing it. Each container image is scanned when its workload appears or
changes, and again every day (reports expire after 24h, which triggers a
rescan), so a CVE published next week against an image already running still
gets caught. It also audits live resources for misconfigurations, Roles for
risky permissions, and images for secrets baked into their layers.

Results are Kubernetes objects (`VulnerabilityReport`, `ConfigAuditReport`,
`ExposedSecretReport`, `RbacAssessmentReport`, `SbomReport`,
`ClusterComplianceReport`) plus Prometheus metrics, which feed the Matrix
alerts, the weekly digest and the Patch Ops cards on Homepage.

This is the cluster's only vulnerability scanner (Harbor's built-in Trivy is
off since 2026-12-15). It has its own Trivy server and database. The only link
to Harbor is that scan jobs pull images through Harbor's pull-through cache.

| | |
|---|---|
| **URL** | None. Detail in Grafana: [Trivy Operator Dashboard](https://grafana.jupitertech.net/d/ycwPj724k); summary on Homepage → Patch Ops → Vulnerabilities |
| **Chart** | [`trivy-operator`](https://github.com/aquasecurity/trivy-operator) from `aquasecurity.github.io/helm-charts`, version pinned in `kustomization.yaml` |
| **Namespace** | `trivy-system` (PSA baseline, warn restricted) |
| **Storage** | 5Gi PVC (default class) for the Trivy server's vulnerability database |
| **Depends on** | Harbor proxy cache (`registry.jupitertech.net`), `mirror.gcr.io` (databases, check bundle), Prometheus, Alertmanager → Matrix |
| **Design** | [`docs/projects/vulnerability-scanning.md`](../../../../docs/projects/vulnerability-scanning.md) |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application for this folder. Server-Side Apply |
| `values.yaml` | Built-in Trivy server, 2 scans at a time (one per node), scan jobs on workers only and not talos4, Harbor mirrors, per-CVE metrics, accepted-risk list |
| `kustomization.yaml` | Renders the chart, adds the network policies, and keeps the Trivy server on workers (its database update would slow etcd's disk) |
| `patch-db-interval.yaml` | Small helper beside the Trivy server: a new database twice a day (see "Database updates") |
| `networkpolicy.yaml` | Default deny, plus DNS, API server, Harbor VIP, HTTPS out, intra-namespace, Prometheus scrapes, and Homepage and Atlas reading the server's `/version` |
| `cronjob-package-lists.yaml`, `scripts/recheck.py` | Package list per running image, rechecked hourly; asks for a rescan where it matters (see "Package lists") |
| `cronjob-grype.yaml`, `scripts/grype_scan.py` | A daily second opinion from Grype, sent to Atlas (see "Grype, the second scanner") |

Elsewhere:

| File | What it is |
|---|---|
| `platform/observability/monitoring/prometheusrule-trivy.yaml` | Recording rules and the "new finding" alerts |
| `platform/observability/monitoring/values.yaml` | Alertmanager routes for `#alerts-vulnerabilities` and `#alerts-critical` |
| `platform/observability/monitoring/cronjob-vulnerability-digest.yaml` (+ configmap) | Weekly digest, Monday 08:30 Adelaide |
| `apps/comms/matrix/configmap-alertmanager-receiver.yaml` | Room mapping for `alerts-vulnerabilities` |
| `apps/other/homepage/values.yaml` | Patch Ops → Vulnerabilities cards |

## Database updates

Trivy normally publishes a database every 6 h. The server takes one every 12 h:
each download unpacks ~2 GB and writes ~9 GB in about two minutes, so not more
often.

Trivy has no setting for this. The server looks every hour and downloads once
the `NextUpdate` date in its `metadata.json` has passed, and every database
says 24 h after it was built. That gave a download every ~18 h, and every 2 h
(always the same file) when Trivy stopped publishing on 2026-12-31. The
`db-interval` container (`patch-db-interval.yaml`) sets that date to 11.5 h
after the last download; the server does the rest itself, without a restart.

```bash
kubectl -n trivy-system logs trivy-server-0 -c db-interval     # next one due
kubectl -n trivy-system exec trivy-server-0 -c trivy-server -- \
  cat /home/scanner/.cache/trivy/db/metadata.json              # all dates, UTC
```

Homepage and Atlas show its age. On Homepage: Patch Ops → Vulnerabilities → "Flaw data age".
A recent `DownloadedAt` with an old `UpdatedAt` means Trivy itself published
nothing new. Check its [build runs](https://github.com/aquasecurity/trivy-db/actions/workflows/cron.yml).

Undo: remove `patch-db-interval.yaml` and its two entries in
`kustomization.yaml`. The next download puts Trivy's own date back.

## Package lists

An image is rescanned when its report is 24 h old. On its own, that makes a new
database reach the reports up to ~36 h late (12 h for the database, see
"Database updates", then 24 h).

The `trivy-package-lists` CronJob (hourly at :42) shortens that to about 13 h
for what matters. It keeps one package list (CycloneDX SBOM, gzipped) per
running image digest on a small volume, **not** in etcd, and rechecks them all
against the Trivy server's database. That takes about a second each and pulls
nothing. A list is made once per digest, a few per run, and dropped after 14
days unused.

Where the recheck differs from the report, it asks the operator for a rescan:

| Difference | Rescan |
|---|---|
| High/Critical with a fix | First in line |
| Other High/Critical, or anything with a fix | Next |
| Medium and lower without a fix | No, waits for the daily rescan |

At most 6 wait at once (`RESCANS_PER_RUN`), so a new database can't set off
scans of everything. It asks by changing the report's `resource-spec-hash`
label: the operator then sees a report for another version of the workload,
scans it, and writes the new report over the old one. The old one stays until
then. Deleting it would leave a gap, in which Atlas sees the flaws as fixed.

It uses the scan jobs' own ConfigMap (ignore rules, severity order, mirrors)
and the Trivy server's own image, so neither is repeated anywhere.

| In the log | Meaning |
|---|---|
| `differs, report older than database` | What a rescan would bring in |
| `rescan asked for` | Asked for now |
| `asked for earlier and not done yet` | The operator hasn't scanned it yet. The same number for hours: look at its log |
| `MISMATCH, same database` | Should not happen. Never rescanned, as it would come back every time |

```bash
kubectl -n trivy-system logs -l app=trivy-package-lists --tail=-1
```

Only the rescans off: set `RESCANS_PER_RUN` to `"0"`.

Undo: remove `cronjob-package-lists.yaml`, the `configMapGenerator` and the
`replacements` from `kustomization.yaml`. Argo CD then deletes the job and its
volume; the lists can be made again at any time.

## Grype, the second scanner

Grype has its own flaw database, so it knows some updates Trivy doesn't
(18 on 2027-01-02, among them nginx in Harbor and Node in Langfuse), and it
keeps learning when Trivy's database stops, as it did on 2026-12-31.

The `grype-scan` CronJob (daily, 5:02am) checks every running image's package
list and sends the result to Atlas, which merges both into one list. It pulls no
app image and leaves Trivy's reports, alerts and rescans alone.

- **Same ignore rules.** Trivy itself applies them to Grype's result
  (`trivy convert --ignore-policy`), so there is one set.
- **Dropped as wrong:** packages without a version, and RPM flaws whose fix is
  what's installed already (Photon's data has those).
- **Cost:** a ~4 GB database, downloaded fresh to the node's disk each day;
  talos5 or talos6 only, never beside a scan, over before the hourly backup.
  Memory limit 7Gi: with less than the database's size it stalls on disk reads.
- **Limit:** the package lists come from Trivy. Grype covers an old Trivy
  database, not a stopped operator.

```bash
kubectl -n trivy-system logs -l app=grype-scan --tail=-1
```

Only log what it finds: set `ATLAS_URL` to `""`. Undo: remove
`cronjob-grype.yaml` and its entries in `kustomization.yaml`. What only Grype
found then stays open in Atlas, marked with the old date, until its row in
`source_snapshots` is replaced or those findings are closed by hand.

## What alerts, and where

| What | Where |
|---|---|
| New finding with a fix, any severity | `#alerts-vulnerabilities`, one message per image + severity, CVE IDs and fixed versions listed |
| New High/Critical with no fix | `#alerts-vulnerabilities` |
| New fixable Critical | also `#alerts-critical` |
| New secret found inside an image | `#alerts-vulnerabilities` |
| Medium/Low/Unknown with no fix | Nowhere (dropped at scrape time; still in the report objects and Grafana's totals) |
| Everything still outstanding, config audits and RBAC (our namespaces) | Weekly digest in `#alerts-vulnerabilities` |
| Operator metrics missing 30m | `#alerts-warning` (`TrivyOperatorDown`) |

"New" means present now but absent both 6h and 1d ago, so the alerts resolve
by themselves within 6h and never repeat. Receivers have `send_resolved` off:
"resolved" means "no longer new", not "fixed".

**The first day is silent on purpose.** Every alert waits for a full day of
history, so the first scan of the whole cluster becomes the baseline instead
of hundreds of messages. The first Monday digest lists that baseline.

## Accepting a risk

Add an entry under `trivy.ignoreFile.vulnerabilities` in `values.yaml`, by PR:

```yaml
    vulnerabilities:
      - id: CVE-2026-00000
        statement: "Only reachable via the admin UI, which is LAN-only"
        expired_at: 2027-01-31
```

After `expired_at` the finding comes back. Ignored findings disappear from the
next scan of each image (within a day, or delete the report to rescan now).

### False alarms

Wrong matches go in `trivy.ignorePolicy` instead, as a Rego rule. Tie each rule
to the package and version (or fixed version) that makes the match wrong, never
to a CVE or a package alone. Test it before the PR, with a scan of the image:

```bash
trivy convert --ignore-policy rules.rego --format json -o after.json scan.json
```

When CoreDNS moves past 1.15.x, raise the version in its rule.

## Useful commands

```bash
kubectl get vulnerabilityreports -A -o wide        # per-container summary
kubectl get exposedsecretreports -A
kubectl get configauditreports -n hermes -o wide
# Rescan one workload now: delete its report and the operator recreates it.
kubectl delete vulnerabilityreport -n <ns> <name>
# Where is a package running? SbomReports are off (values.yaml, 2026-12-04:
# ~510 MiB of objects nothing read). Use Harbor's SBOM for an image, or the
# packages.txt next to a patched image's *.patch.yaml.
```

## Gotchas

- **Never run Trivy 0.69.4–0.69.6.** Those releases (binary and images) were
  the March 2026 supply-chain compromise (CVE-2026-33634). The chart pins its
  Trivy image; check it on every chart bump.
- **The GHCR OCI chart is stale** (stops at 0.32.1); use the Helm repo.
- **Docker Hub mirror key is `index.docker.io`**, not `docker.io`: the
  operator matches mirrors against the normalised image name.
- **Scan jobs don't use the Talos registry mirrors.** They pull layers
  themselves, so mirrors are configured here too (`trivy.registry.mirror`).
  Keep both lists in step when Harbor gains a proxy project.
- **Node (infra) checks and CIS compliance are off.** They read kubelet/etcd
  files from the host, which don't exist on Talos.
- **Never two scan jobs on one node.** Each scan job runs a Trivy container
  per image in the workload, all at once. With 2 jobs on talos1, it hit Talos'
  OOM controller twice on 2026-11-07: it killed kube-apiserver, the Longhorn
  instance-manager (every volume on the node detached), Grafana and the Argo
  controller, because it only picks pods without a memory limit. The scans
  themselves have limits and were never touched. Since 2026-12-14 a required
  pod anti-affinity enforces one job per node, and `scanJobsConcurrentLimit`
  equals the number of nodes scans may use (2 now). If you remove the
  anti-affinity, set the limit back to 1.
- **Scans stay off the control planes and talos4.** Their scratch writes land
  on the node's system disk. On talos1-3 that is etcd's disk (scans there
  pushed etcd commits past 250 ms); talos4's BX500 (a budget drive without
  its own DRAM cache) also carries Longhorn replicas and stalls under bursts.
  Re-add talos4 (and raise the limit to 3) once that disk is replaced.
- **Invisible to the scanner:** packages installed when a container starts
  (e.g. research-worker's `apk add`). Bake them into an image to get them scanned.
- **The operator wrote UNKNOWN for findings Trivy had rated** (upstream
  #3022/#3147, still in 0.37.0). It reads
  `VendorSeverity[SeveritySource]`, and Trivy's default `auto` leaves the
  source empty when only another vendor (in practice Red Hat) rated the
  CVE. `trivy.configFile` in `values.yaml` gives Trivy an explicit
  `severity-source` order, so a source is always named. What's still
  UNKNOWN is unrated everywhere. When the operator is fixed upstream,
  remove the config file and compare a rescan.
- **A report over 1.5 MiB is never saved.** etcd refuses it ("etcdserver:
  request is too large"; the API server stops at 3 MiB, "Request entity too
  large"), so the image shows no findings at all. The only sign is
  `Reconciler error` lines in the operator log. `trivy.ignorePolicy*` in
  `values.yaml` keeps them small:
  - **Everywhere:** `linux-libc-dev` is dropped. It is kernel headers, and
    containers run on the Talos host kernel.
  - **crawl4ai and flaresolverr only:** unfixed Medium/Low/Unknown are dropped
    too, plus Chromium's duplicate packages. Atlas therefore has fewer
    findings for those two than for other images.

  A new image with this problem gets its own key (the most specific key
  replaces the global policy, so copy the global rule into it). Check a big
  image locally first, with the same Trivy version: `trivy image --scanners
  vuln --format json --ignore-policy policy.rego <image>`. At about 510 bytes
  per finding, stay under ~3,000 findings.
