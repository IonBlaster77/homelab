# Tetragon

Records every process that starts on a node, inside pods and on the node
itself: which program, with which arguments, as which user, started by what. It
watches from the node's kernel through eBPF, so apps need no changes. **It only records.** There are no
TracingPolicies here, and blocking would need one.

**Status: all workers** (since 2026-12-28) **and two control
planes**: talos2 (added late 2026-12-28) and talos1 (2026-12-30). talos3, the etcd leader, comes last.

| | |
|---|---|
| **URL** | None. Events in Grafana → Explore → Loki: `{namespace="tetragon", container="export-stdout"}` |
| **Chart** | [`tetragon`](https://github.com/cilium/tetragon) from `helm.cilium.io`, version pinned in `kustomization.yaml` |
| **Namespace** | `tetragon` (PSA privileged) |
| **Storage** | No PVC or database. Export file on the node's own disk, `/var/log/tetragon`, 150 MB at most |
| **Depends on** | Alloy → Loki (events), Prometheus (metrics) |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application for this folder. Server-Side Apply |
| `kustomization.yaml` | Renders the chart; adds what it has no values for |
| `values.yaml` | Which node, what is exported, secret redaction, metrics |
| `namespace.yaml`, `networkpolicy.yaml` | Namespace and its default deny |
| `../kyverno/exceptions/exception-tetragon.yaml` | Why it may run with host access |

## What is stored

- **Every process start on the node:** all pods in every namespace, plus the
  node's own processes (no pod name on the event). Left out: Kubernetes health
  checks, and Longhorn's constant `nsenter -V` (it only prints a version)
  and its hourly `ls -1` of its own backup folders. Network flows are Hubble's job.
- **At most 2,000 events a minute per node.** The rest are lost but counted.
- **Kept 14 days** (`retention_stream` in `../../observability/loki/values.yaml`);
  other logs keep 30.
- **Left out of the daily log digest and Hermes' error summary:** these are
  recorded commands, not log messages.
- **Secrets in command lines are replaced with `*****`**, best effort: common
  forms like `--password x`, `TOKEN=x`, `user:x@host`, `curl -u`,
  also inside `sh -c "…"` and with spaces in the value. A secret in another form
  is stored as typed, and Loki has no login. Known gap: `-e "TOKEN=a b"` as one
  quoted argument hides only the part before the space.

## Checks before adding the other control planes

After about a day on the workers. First 17 minutes on talos5: about 700 events a
minute, 5.5 KB each before compression, none dropped, agent at 304 MiB:

| Check | How | Pass |
|---|---|---|
| Loads on kernel 7.3 | `kubectl logs -n tetragon ds/tetragon -c tetragon` | No BPF load errors, pod Ready, 0 restarts |
| Events arrive | Run `id` in research-worker, then search Loki | It shows up with pod and parent |
| Redaction works | Run `echo --password test123` with `/bin/echo` there | Loki shows `*****` |
| Memory | Grafana | Well under the 1.25Gi limit. Usually 250-550Mi, with peaks up to 874Mi for a few minutes after the hourly Longhorn backup (2026-12-29) |
| Log volume | `sum(bytes_over_time({namespace="tetragon"}[24h]))` in Loki | Loki compresses to about a quarter. 14 days of all six nodes must fit its 40Gi volume, with ~6 GB already used; otherwise grow it |
| Loki memory | Grafana, `loki-0` (1.0 of 2 GiB on 2026-12-28) | Stays below ~1.6 GiB: pattern detection also reads these events |
| Drops | `tetragon_export_ratelimit_events_dropped_total` | Rare; otherwise deny the noisy program, not its namespace |

Then the control planes one at a time (etcd shares their disk). They have no
taint: the affinity in `values.yaml` is what keeps the agent off them.

## Gotchas

- **Talos needs the `/sys/kernel/tracing` mount** in `values.yaml`.
- **It uses the host network**, so ports 2112 (metrics) and 6789 (health) are
  open on the node's address, and network policies don't apply to it.
- **Rollback:** remove `app.yaml` through git, or revert the PR. The agent
  unloads its programs when it stops (if it is killed hard, some can stay until
  the node reboots; they only observe), and no app depends on it.
