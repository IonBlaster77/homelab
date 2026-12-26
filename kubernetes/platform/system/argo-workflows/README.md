# Argo Workflows

A workflow engine: each step of a job runs as its own pod. Here it is used
for one thing, building container images from this repo with rootless
BuildKit (the `build-image` template). Separate from Argo CD, which deploys;
this runs jobs.

| | |
|---|---|
| **URL** | None yet. The UI is reachable only by `kubectl port-forward` (see Gotchas) |
| **Chart** | [`argo-workflows`](https://github.com/argoproj/argo-helm/tree/main/charts/argo-workflows) from `argoproj.github.io/argo-helm`, version pinned in `kustomization.yaml` |
| **Namespaces** | `argo-workflows` (controller + UI, PSA `restricted`), `argo-builds` (build pods, PSA `privileged`; see below) |
| **Storage** | None |
| **Depends on** | Kubernetes API; github.com for sources; Harbor (`registry.jupitertech.net/homelab`) for pushes |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application: this folder, which also renders the chart (`helmCharts` in `kustomization.yaml`). Uses Server-Side Apply |
| `values.yaml` | Chart values: workflow pods go to `argo-builds`, parallelism 2, seccomp for restricted PSA, `server` auth mode |
| `kustomization.yaml` | Lists this folder's own manifests |
| `namespace-argo-builds.yaml` | The build sandbox namespace; its header explains the `privileged` label |
| `rbac-server.yaml` | The UI server's permissions: the chart's, minus reading Secrets. Compare with the chart on upgrades |
| `networkpolicy.yaml` | Default-deny for both namespaces, plus DNS, API server, HTTPS out for builds, Prometheus and Homepage in |
| `workflowtemplate-build-image.yaml` | The reusable image build (BuildKit, daemonless, as uid 1000), pushing to Harbor |
| `workflowtemplate-patch-image.yaml` | Patches a third-party image's OS packages with Copacetic and pushes `homelab/patched/*`; also the ConfigMap with the Trivy output templates. docs/projects/image-patching.md |
| `workflowtemplate-patch-go.yaml` | Rebuilds a Go program in a third-party image from its source with newer Go and fixed libraries (as-is rebuild must match upstream byte for byte first). docs/projects/image-patching.md, "Go programs" |
| `workflowtemplate-patch-photon.yaml` | Patches the OS packages of a Photon OS image (Harbor's), which copa can't: `tdnf update` in a Photon tooling stage, changed files layered onto upstream, Trivy-verified before crane pushes `homelab/patched/*`. docs/projects/image-patching.md, "Photon OS images" |
| `workflowtemplate-patch-python.yaml`, `patch-python/pyfix.py` | Upgrades (`name==version`) or removes (`-name`) PyPI packages in every folder an image keeps them, run by the image's own Python as one RUN layer; Trivy-verified before crane pushes. docs/projects/image-patching.md, "Python packages" |
| `workflowtemplate-patch-dotnet.yaml`, `patch-dotnet/dnfix.py` | Replaces the bundled .NET runtime (`runtime=x.y.z`) and NuGet libraries of self-contained .NET apps from nuget.org packages, on a copy of the image; Trivy-verified before crane pushes. docs/projects/image-patching.md, ".NET apps" |
| `secret-registry-push.sops.yaml` | Push credential: Harbor robot `robot$homelab+argo-builds` (push+pull on project `homelab` only). Created and rotated (`--rotate`) by `restructure-tools/harbor-build-robot.sh` |

The chart makes the CRDs, controller, UI server and RBAC. The `argo-workflows`
namespace itself is created by Argo CD with its PSA labels
(`managedNamespaceMetadata` in `app.yaml`).

## Gotchas

- **`argo-builds` is labelled `privileged`, but the pods aren't.** Rootless
  BuildKit needs an `Unconfined` seccomp profile, which `baseline` forbids,
  and PSA has nothing in between. The build pod still runs as uid 1000 with
  no privileged flag, host namespaces or added capabilities. Treat any pod
  there that wants more as a red flag.
- **`server` auth mode means no login.** The UI acts as its own
  ServiceAccount. That's only acceptable because it isn't exposed. Switch to
  SSO (Authentik) or put it behind Cloudflare Access before giving it a hostname.
- **Images go to Harbor, which runs in this cluster.** Project `homelab` is
  public read (Harbor is LAN-only), so pods pull without imagePullSecrets.
  Renovate can't see Harbor, so whatever builds an image raises its own
  tag-bump PR. Good for dev/preview images; replicate anything prod-critical
  off-cluster (e.g. to ghcr) first, or a cluster rebuild can't pull it until
  Harbor is restored.
- **Parallelism is capped at 2** to protect cluster CPU; raise it when there
  is dedicated build capacity.
- **Server-Side Apply** is required: the Workflow CRDs are too large for a
  client-side apply's last-applied annotation.
