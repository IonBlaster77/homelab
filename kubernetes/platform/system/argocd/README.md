# Argo CD

The GitOps engine: it watches this repo and keeps the cluster matching it.
This app is Argo CD **managing itself**: its own Deployments, config and RBAC
come from the chart here, and the root app (`bootstrap/bootstrap-apps.yaml`)
finds every other app's `app.yaml`.

| | |
|---|---|
| **URL** | https://argocd.jupitertech.net (via the Gateway) and https://10.77.20.50 (LAN, for emergencies; self-signed certificate, `lan-https.yaml`). CLI on that address: `--grpc-web --insecure` |
| **Chart** | Upstream `argo-cd` **10.20.9** (Argo CD v3.6.6, Helm 4; chart NetworkPolicies on), vendored in `chart/charts/` inside an umbrella chart. Every image is pinned `tag@digest` (MS-17) |
| **Namespace** | `argocd` (Helm release `argocd`, installed at bootstrap and adopted) |
| **Sync** | **Manual.** Nothing here changes until someone syncs this app |
| **Depends on** | Cilium, the Gateway; the SOPS plugin sidecar is configured in `bootstrap/` |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application, **manual sync**, two sources: `chart/` and this folder. Server-Side Apply plus `ignoreDifferences` |
| `chart/` | Umbrella chart: `Chart.yaml`/`Chart.lock` (argo-cd 10.20.9), the vendored `.tgz`, and `values.yaml` (all settings under `argo-cd:`) |
| `kustomization.yaml` | Lists this folder's own manifests (not `chart/`) |
| `networkpolicy.yaml` | Default deny for the namespace plus what each component connects to. New repository hosts on a port other than 443, or notification services, need a rule here |
| `httproute.yaml`, `referencegrant.yaml` | `argocd.jupitertech.net` → `argocd-server:80` |

## The two copies of the values

- `chart/values.yaml` is what Argo CD renders when syncing itself.
- `bootstrap/argocd-values.yaml` is the first-install copy from the bootstrap
  runbook. Not nested under `argo-cd:`, and some sizing has drifted from
  the live copy; the image pins, probes and read-only settings match
  (2026-12-15). Change both together.

## Gotchas

- **Never sync this app casually.** A bad self-sync can leave Argo CD unable
  to sync anything, including the fix. Review `argocd app diff argocd`
  first, and keep a `helm` path in mind for recovery
  (`helm upgrade argocd ... -f bootstrap/argocd-values.yaml` from WSL).
- **Changing an Application's own `app.yaml`** needs the root app
  (`bootstrap-apps`) synced first; the target app's "Synced" status alone
  doesn't prove your edit landed.
- **Probes (MS-07, 2026-12-15).** The chart's optional probes are on for
  the ApplicationSet controller, notifications, Dex and Redis. The
  application controller's liveness probe is on only for a real hang
  (~5 min of no `/healthz`); upstream leaves it off because restarting an
  overloaded controller makes things worse. The two CMP sidecars listen
  only on a unix socket, so their probes check that the socket exists.
- **The CMP sidecars run read-only (MS-13)** with their own `/tmp`
  emptyDirs. The plugin server unpacks repos under `/tmp/_cmp_server`, and
  the sops-kustomize script works in `mktemp -d`; kustomize keeps its helm
  home in a temp dir. Tested 2026-12-15 in a throwaway pod (dummy age key,
  the VPA app plus an encrypted test Secret): same 54 objects as the live
  app, decryption worked. If a plugin ever needs to write elsewhere, it
  fails with "read-only file system" and every sops-kustomize app goes
  Unknown: `kubectl -n argocd rollout undo deploy/argocd-repo-server`
  restores the last working ReplicaSet without Argo CD.
- **`server.insecure: true`**: Argo CD serves plain HTTP on port 80; TLS ends
  at the Gateway.
- **The `claude-code` account** (`accounts.claude-code: apiKey` in values) is
  the scoped read+sync account used for automation.
- **Upgrading:** bump `chart/Chart.yaml`, `helm dependency update`, commit the
  new `.tgz` and `Chart.lock` (delete the old one), update
  `bootstrap/argocd-values.yaml` if values change, review the diff, sync.
