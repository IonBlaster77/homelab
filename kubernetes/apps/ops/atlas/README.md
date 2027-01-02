# Atlas

Homelab ops, security and governance in one place: the collector and its
database (vulnerability and policy-violation history, risk ranking), and
since 2026-11-28 the web UI (`atlas-web`: the start page and Security). The
collector's metrics also feed the Homepage Patch Ops → Compliance cards. Code: [`services/atlas/`](../../../../services/atlas/README.md).

| | |
|---|---|
| **URL** | https://atlas.jupitertech.net (read-only). Public through the Cloudflare tunnel behind Cloudflare Access (Authentik + passkey), **no AdGuard rewrite on purpose**: the API rejects requests without a valid Access token, so a LAN rewrite to the Gateway VIP would only ever get 401 |
| **Image** | `registry.jupitertech.net/homelab/atlas:<git sha>`, built from `services/atlas` by the `build-image` WorkflowTemplate |
| **Namespace** | `atlas` (PSA `restricted`) |
| **Database** | CNPG `atlas-db` (2 instances), point-in-time recovery to RustFS `s3://cnpg/atlas-db/` |
| **Reads** | Trivy `VulnerabilityReports`, `ReplicaSets`, Kyverno `PolicyReports`/`ClusterPolicyReports`, Pod and Job metadata, Services, `HTTPRoutes` (cluster-wide, read-only), the `cloudflared-config` ConfigMap, Prometheus |
| **Internet egress** | HTTPS to `www.cisa.gov`, `epss.empiricalsecurity.com`, `cloudflare-dns.com`, `api.github.com` only (`toFQDNs`, policy `atlas-collector-internet-feeds`) |

## What the collector does

Every 10 minutes it lists Trivy's reports, skips those of ReplicaSets scaled
to 0 (old rollout revisions), and compares what it sees with the database:

- **findings:** one row per image repository + vulnerability + package, with
  first seen, fix available (exposure clock), fix within our control
  (remediation clock, the SLA one), resolved and how.
- **finding_events:** append-only history of every change.
- **finding_sightings:** which namespace, workload, container and image
  digest each finding is in.
- **scan_reports:** each distinct raw report, stored once.
- **collector_runs:** one row per run, with counts or the error.

On its first start (empty database) it imports history from Prometheus
(`trivy:vulnerability:present`, kept 60 days). If a run sees fewer than half
the reports of the last good run, it resolves nothing, so an API hiccup
can't close every finding at once.

A missing report is not a fixed flaw: Trivy deletes a report when it is 24 h
old and then rescans, and a new version has none until its first scan. So a
finding stays open while a workload it was seen in still exists and has no
report (`waiting.ts`; `keptForScan` and `workloadsAwaitingScan` in the run's
stats). If only one of a workload's containers lacks a report, it waits two
hours, as that container may have been removed. Before 2027-01-02 these gaps
were recorded as resolved and reopened (~6,000 findings on 2026-12-28), so
older `resolved` events overstate what was fixed.

Each run also records the age of the oldest scan, and when Trivy built its
flaw database (the Trivy server's `/version`, `TRIVY_SERVER`). The page shows
both beside "Results read", amber past 30 h. An old database means newer flaws
are missing everywhere, however fresh the scans are.

The same run then reads Kyverno's reports (on its own: a Kyverno failure
never stops the vulnerability part, `stats.policy.error` records it):

- **policy_violations:** one row per policy + rule + **workload**. Kyverno
  reports every Pod, ReplicaSet and controller separately; they are folded
  up to the owner (Pod → ReplicaSet → Deployment, Pod → Job → CronJob, CNPG
  pods → their `Cluster`, Longhorn pods → their `InstanceManager`), so a
  rollout doesn't look like a fix plus a new violation. Static pods keep
  their own name. Resolved as `fixed` (workload still reported, now passes)
  or `removed` (nothing reports it any more).
- **policy_violation_events:** first_seen, resolved, reopened.
- The first policy run is marked `baseline`, so "new this week" doesn't count
  the starting backlog. The same half-the-reports guard applies.

Metrics (`/metrics`): `atlas_policy_violations_open{policy,category,workload_namespace}` (not `namespace`: Prometheus sets that to `atlas` at scrape time),
`atlas_policy_workloads{policy,category,result}`,
`atlas_policy_violations_new_7d`, `atlas_policy_violations_resolved_7d{resolution}`,
`atlas_policy_last_success_timestamp_seconds` (alert `AtlasPolicyIngestStale`),
`atlas_trivy_db_built_timestamp_seconds`.

## Risk ranking

Open findings are ranked P1–P4 by real risk, CVSS severity second
(`services/atlas/src/collector/priority.ts`, defaults to tune):

| | Rule |
|---|---|
| **P1** | Known exploited: in CISA's KEV catalog |
| **P2** | EPSS ≥ 10% and not rated Low, or Critical/High on an internet-reachable workload |
| **P3** | Critical/High with EPSS ≥ 1%, or on a LAN-reachable workload; Low with EPSS ≥ 10% |
| **P4** | Everything else |

The SLA stays per severity (Critical 7, High 30, Medium 90, Low 180 days),
but a KEV finding gets at most 7 days.

### What can be done about it

Every open finding is in one group (`services/atlas/src/api/groups.ts`), checked in this order:

| Group | Rule |
|---|---|
| `none` | No fixed version is published |
| `waiting` | A fix exists, but the image is on the hold list (`configmap-holds.yaml`) |
| `update` | A newer image is out. Not checked: whether it contains the fix |
| `rebuild` | A fixed package exists, but no newer image: we can rebuild it |

Overdue counts `update` and `rebuild` only, plus anything in KEV even if held.
The clock starts when a newer image came out or, without one, when the fixed
package did. Once we run the newest image and it still has the flaw, the
finding goes back from `update` to `rebuild` (event `fix_out_of_control`).

Inputs, each refreshed on its own (a failure never stops the rest of the run):

- **source_snapshots** (every run): the latest copy of our updates on GitHub,
  for the Updates page. Read without a token: GitHub allows 60 requests an hour
  for the whole home connection, so a run looks closely only at pull requests
  that changed and stops at 20 left. If GitHub is away the last copy stays and
  the page shows its age (`atlas_updates_last_success_timestamp_seconds`).
  Only Renovate's own pull requests count, and review facts only from
  `github-actions[bot]`. `GITHUB_UPDATES=false` turns it off.
  A second row, `history`, holds the lines the Hardware, Network and Compliance pages draw
  (the last day, and two months of disk wear), read from Prometheus. The web
  pods may only ask Prometheus for current values, so the collector does it.
  A third, `rules`, is the list of Kyverno rules and approved exceptions: what
  each is about, and whether it blocks a change or only reports.
  A fourth, `media`, is what the media apps say (what is playing, downloads and queues every 2
  minutes, the library and search sites every 10), for the Media page. The
  logins are Homepage's, in `secret-atlas-media.sops.yaml`: change one and
  change both. `JELLYFIN_KEY` is Atlas's own; without it the page says that
  Now playing is not set up. The apps have no read-only keys, so `atlas-collector-media` in
  `networkpolicy.yaml` allows only the exact reads, plus qBittorrent's sign-in.
  A fifth, `grype`, is the second scanner's last result (see "Two scanners").
- **vuln_intel** (every 6 h): CISA KEV (dates, ransomware use) and FIRST EPSS
  (score and percentile) for every CVE Atlas has. GHSA-only IDs never match.
  A failed download keeps the previous values (`atlas_intel_feed_ok`). A CVE
  newly added to KEV writes a `kev_listed` event on each of its open findings
  (`baseline` on the very first refresh).
- **workload_exposure** (every run): `internet` = a hostname with a public
  DNS record that the Cloudflare tunnel forwards (through an HTTPRoute, or a
  direct tunnel rule such as `auth`), still behind Cloudflare Access;
  `lan` = an HTTPRoute without a public record, or a LoadBalancer Service.
  Services are followed to pods by selector and folded up to the workload
  the same way as policy violations, so names match `finding_sightings`.
  Public DNS is checked through Cloudflare DNS-over-HTTPS, because the
  cluster's DNS (AdGuard) answers every hostname with the LAN VIP. A
  finding's exposure is its most exposed active sighting.

Metrics: `atlas_findings_open_priority{priority,severity,exposure,kev}`,
`atlas_workloads_exposed{exposure}`, `atlas_intel_matched{feed}`,
`atlas_intel_feed_ok{feed}`; alerts `AtlasExposureStale`,
`AtlasThreatIntelStale`, `AtlasThreatIntelFeedFailing`.

### Two scanners

Grype checks the same images once a day (`platform/security/trivy-operator`,
"Grype, the second scanner") and sends its result to the collector
(`PUT /grype`, the only thing that job may do here). Every run merges it with
Trivy's reports (`services/atlas/src/collector/grype.ts`):

| Grype has | Atlas shows |
|---|---|
| A flaw Trivy has too, under any of its names | One finding, "Trivy and Grype" |
| A fix for a flaw Trivy has without one | Trivy's finding, with that fix |
| An update Trivy doesn't have | A finding, "Grype only" |
| Another flaw, in a package Trivy already wants updated | Nothing new: same update |
| A flaw without a fix that Trivy doesn't have | Only a count |

A "Grype only" finding closes when Grype has checked the image and no longer
finds it. Until then (a newer image, a failed run, no result at all) it stays.
The Security page shows the age of both databases. Grype's findings are in
Atlas and its counts only: the Matrix alerts still come from Trivy alone.

## Start page

What needs a look, every app with its status, and the lab's health.
`services/atlas/src/api/home.ts` has the queries and the rules.

- **Change the apps, groups or favourites:** edit `configmap-start-page.yaml`.
  No restart needed. A mistake in it fails CI; if one still gets through, the
  page says what is wrong and shows no apps.
- **Live status** comes from Prometheus, which `atlas-web` may only ask two
  things (`networkpolicy.yaml`): a query, and the active alerts. Every query
  is fixed in the code or in that file; the browser can't send one.
- **No data is never shown as healthy:** it is "unknown", and a query that
  fails is listed under what needs a look.
- **Alerts** show their own summary unless `alerts` in the file gives plainer
  words. Only `warning` and `critical` count.
- **Parked** apps are off on purpose (`parked` in the file) and don't count.

## Numbers differ from Homepage

Homepage counts Prometheus series (unique image + CVE + package +
severity + fixed version), and unfixed Medium/Low/Unknown are dropped at
scrape time. Atlas counts one finding per image + CVE + package and keeps
every severity, `UNKNOWN` included. There were ~17,000 `UNKNOWN` until
2026-12-15, mostly an operator bug: see the trivy-operator README. Now only
CVEs no source has rated should be `UNKNOWN`. Exceptions, filtered
before the report is written (trivy-operator `values.yaml`,
`trivy.ignorePolicy*`):

- `linux-libc-dev` (kernel headers) is never reported.
- crawl4ai and flaresolverr also lose unfixed Medium/Low/Unknown, and
  Chromium's duplicate packages. Their full reports were too big to save.

## Gotchas

- **New images:** every PR that touches `services/atlas` builds one on GitHub
  (the `atlas` workflow). `scripts/ops/patch-go.sh import <run id>` brings it
  into Harbor. Without internet, use the `build-image` template instead (it
  runs on talos4, the only node allowing user namespaces). Then update the tag
  and digest in `deployment-collector.yaml` and `deployment-web.yaml`. Merging a
  Renovate PR for `services/atlas` deploys nothing until that happens.
- **Backup key:** `secret-atlas-db-backup.sops.yaml` was made by
  `REPO=<worktree> ~/homelab/restructure-tools/rustfs-cnpg-provision.sh atlas-db`
  (RustFS user `cnpg-atlas-db`, prefix `s3://cnpg/atlas-db/` only).
- **First base backup by hand** after the first sync (cnpg-barman-cloud
  README), like every new CNPG cluster.
- **Schema changes** are migrations: edit `services/atlas/src/db/schema.ts`,
  run `npm run db:generate`, commit the new SQL. The collector applies it on
  start.
