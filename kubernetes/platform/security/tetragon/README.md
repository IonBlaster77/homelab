# Tetragon

Records every process that starts on a node, inside pods and on the node
itself: which program, with which arguments, as which user, started by what. It
watches from the node's kernel through eBPF, so apps need no changes. **It only records.** There are no
TracingPolicies here, and blocking would need one.

**Status: trial on talos5 only** (since 2026-12-28). talos5 runs Hermes and
research-worker, the pods most worth watching.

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
  node's own processes (no pod name on the event). Only Kubernetes health checks
  are left out. Network flows are Hubble's job.
- **At most 2,000 events a minute per node.** The rest are lost but counted.
- **Kept 14 days** (`retention_stream` in `../../observability/loki/values.yaml`);
  other logs keep 30.
- **Left out of the daily log digest and Hermes' error summary:** these are
  recorded commands, not log messages.
- **Secrets in command lines are replaced with `*****`**, best effort: common
  forms like `--password x`, `TOKEN=x`, `user:x@host`, `curl -u`. A secret in
  another form is stored as typed, and Loki has no login.

## Checks before adding nodes

After about a day on talos5:

| Check | How | Pass |
|---|---|---|
| Loads on kernel 7.3 | `kubectl logs -n tetragon ds/tetragon -c tetragon` | No BPF load errors, pod Ready, 0 restarts |
| Events arrive | Run `id` in research-worker, then search Loki | It shows up with pod and parent |
| Redaction works | Run `echo --password test123` with `/bin/echo` there | Loki shows `*****` |
| Memory | Grafana | Well under the 1Gi limit |
| Log volume | `sum(bytes_over_time({namespace="tetragon"}[24h]))` in Loki | Loki compresses to about a quarter. 14 days of all six nodes must fit its 20Gi volume, with ~6 GB already used; otherwise grow it |
| Loki memory | Grafana, `loki-0` (1.0 of 2 GiB on 2026-12-28) | Stays below ~1.6 GiB: pattern detection also reads these events |
| Drops | `tetragon_export_ratelimit_events_dropped_total` | Rare; otherwise deny the noisy program, not its namespace |

Then the other workers, and control planes one at a time (etcd shares their
disk).

## Gotchas

- **Talos needs the `/sys/kernel/tracing` mount** in `values.yaml`.
- **It uses the host network**, so ports 2112 (metrics) and 6789 (health) are
  open on the node's address, and network policies don't apply to it.
- **Rollback:** remove `app.yaml` through git, or revert the PR. The agent
  unloads its programs when it stops (if it is killed hard, some can stay until
  the node reboots; they only observe), and no app depends on it.
