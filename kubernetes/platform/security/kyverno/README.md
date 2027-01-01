# Kyverno

Policy engine for the cluster's manifest standards. It checks every live
object against the rules below and writes the results as `PolicyReport`
objects. Most policies only report; a first group also blocks (see "What
blocks"). Every webhook fails open.

Trivy Operator answers "what known vulnerabilities are in our images?".
Kyverno answers "is what we deploy configured the way we said it would be?".

| | |
|---|---|
| **URL** | None. Homepage → Patch Ops → Compliance (via the Atlas collector, which keeps the history in atlas-db); detail with `kubectl get policyreports -A` (below) |
| **Charts** | [`kyverno`](https://github.com/kyverno/kyverno) and `kyverno-policies` from `kyverno.github.io/kyverno`, pinned to the same release: the engine in `kustomization.yaml`, the policies in `app.yaml` |
| **Namespace** | `kyverno` (PSA restricted) |
| **Storage** | None (reports are API objects) |
| **Depends on** | API server; cert-manager for the webhook certificate (issue and renewal); images through Harbor's GHCR proxy |
| **Design** | [`docs/projects/manifest-standards.md`](../../../../docs/projects/manifest-standards.md) |

## What it checks

| ID | Policy | What fails |
|---|---|---|
| MS-03 | `ms-03-requests` | A Pod container or init container without a CPU and memory request |
| MS-07 | `ms-07-probes` | A Deployment / StatefulSet / DaemonSet container without readiness and liveness probes |
| MS-08 | upstream `kyverno-policies`, 18 policies | Pod Security Standards **restricted** (baseline + restricted: privileged, host namespaces/ports/paths, capabilities, runAsNonRoot, seccomp, privilege escalation, volume types, ...) |
| MS-09 | `ms-09-image-tag` | An image with no digest and no tag, or `:latest` |
| MS-10 | `ms-10-netpol` | A Namespace with no CiliumNetworkPolicy selecting every pod (empty `endpointSelector`), so its pods aren't deny-by-default |
| MS-11 | `ms-11-psa-label` | A Namespace without a valid `pod-security.kubernetes.io/enforce` label |
| MS-13 | `ms-13-readonly-rootfs` | A container or init container without `readOnlyRootFilesystem: true` |
| MS-14 | `ms-14-sa-automount` | A pod that doesn't set `automountServiceAccountToken` explicitly (`false` unless it calls the API) |
| MS-15 | `ms-15-no-default-sa` | A pod running as the namespace's `default` ServiceAccount |
| MS-16 | `ms-16-image-registry` | An image from a registry Harbor doesn't mirror, so it never goes through Harbor. Keep its list in step with the Talos `RegistryMirrorConfig` |
| MS-17 | `ms-17-image-digest` | An image without a `@sha256:` digest |
| MS-18 | `ms-18-no-default-namespace` | A pod, pod controller or Service in `default` (the apiserver's `kubernetes` Service and Talos's `talos` Service, label `provider: talos.dev`, excepted) |
| MS-19 | `ms-19-rbac-cluster-admin` | A ClusterRoleBinding or RoleBinding to `cluster-admin` (bootstrap bindings excepted) |
| MS-20 | `ms-20-rbac-wildcards` | A ClusterRole or Role with `*` in verbs or resources (bootstrap and aggregated roles excepted) |
| MS-21 | `ms-21-rbac-escalation` | A ClusterRole or Role granting `escalate`, `bind` or `impersonate` |
| MS-22 | `ms-22-rbac-secrets` | A ClusterRole that can get/list/watch every Secret (rules limited by `resourceNames` pass) |
| MS-23 | `ms-23-rbac-system-groups` | A binding to `system:anonymous`, `system:unauthenticated` or `system:authenticated` |
| MS-24 | `ms-24-service-exposure` | A NodePort Service, `externalIPs`, or a LoadBalancer Service without a `homelab/exposure` reason (10+ characters) or still allocating NodePorts |
| MS-25 | `ms-25-cert-key-strength` | A cert-manager Certificate whose key isn't ECDSA P-384/P-521 or RSA 3072+ (an unset `privateKey` is cert-manager's RSA 2048 and fails) |
| MS-26 | `ms-26-gateway-pq-kex` | A TLS-terminating Gateway listener without `X25519MLKEM768` first in `tls.options["cilium.io/tls-ecdh-curves"]` (Cilium 1.21+; on 1.20 every listener fails) |
| MS-27 | `ms-27-toolbox-images` | A public network/debug toolbox image (`nicolaka/netshoot` and similar). Use `ghcr.io/ionblaster77/patched/nettools` |
| MS-28 | `ms-28-internal-ca-scope` | A Certificate from the `homelab-internal` CA that isn't a plain server certificate for full Service names in its own namespace (a CA, client auth, unset `usages`, a `commonName`, a short name or another namespace's name) |
| MS-29 | `ms-29-db-server-cert` | A CloudNativePG Cluster without `serverTLSSecret`/`serverCASecret` set to `<cluster>-server-tls`, or a database Certificate from another issuer |

MS-13..MS-29 each carry a `homelab/controls` annotation naming the NIST
800-53 controls (and the Essential Eight strategy, where one fits) they give
evidence for, and a category Atlas groups by: Workload hardening, Supply
chain, Access control, Network exposure, Cryptography.

MS-10 is cross-object: it looks up the namespace's CiliumNetworkPolicies
(read access in `rbac.yaml`). At admission a new Namespace has none yet and
always fails; the hourly background scan, which is what the reports show,
has the real answer. It is checked with `kyverno apply --cluster`, not in the
fixtures.

MS-08 reports every pod against `restricted`, whatever its namespace's PSA
label says, so privileged-by-design pods (Cilium, Longhorn, node-exporter,
gluetun) show up as failures until their exceptions are
written. That is expected in phase 0.

Framework mapping, for Atlas: MS-08 is the Pod Security Standards profile
that CIS Kubernetes Benchmark section 5.2 and the NSA/CISA Kubernetes
Hardening Guide describe. Trivy Operator's `ClusterComplianceReport`
(`k8s-nsa-1.0`, `k8s-pss-*`) checks the same ground from the scanner side.

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application, two sources: the policies chart, and this folder (which renders the engine chart). Server-Side Apply |
| `values.yaml` | Engine: GHCR images, fail-open webhooks, admission reports off, exceptions only from this namespace, background/cleanup controllers off, 2 admission replicas, reports controller on workers only, sizing |
| `values-policies.yaml` | Pod Security Standards set to `restricted`; Audit, except the three that block |
| `policies/` | Our own CEL `ValidatingPolicy` rules (MS-xx) |
| `policies/tests/` | `kyverno test` fixtures: a passing and a failing resource per rule, plus edge cases. Not applied to the cluster. `tests/hardening/` holds the MS-13..MS-24 set, `tests/toolbox/` MS-27, `tests/crypto/` MS-25, `tests/internal-ca/` MS-28. `rendered-test.yaml` files hold MS-26, MS-29 and (`tests/pod-security/`) the chart's blocking rules |
| `certificates.yaml` | The webhook certificate (ECDSA P-384, 90 days) and its own small CA, from cert-manager. `extraArgs` in `values.yaml` points Kyverno at them |
| `rbac.yaml` | Read-only ClusterRoles aggregated into the reports and admission controllers: RBAC objects (MS-19..MS-23), CiliumNetworkPolicies (MS-10), Gateways (MS-26) and CloudNativePG Clusters (MS-29) |
| `kustomization.yaml` | Lists this folder's own manifests |
| `networkpolicy.yaml` | Default deny, plus DNS, API server out, webhook in from the API server (:9443), intra-namespace, Prometheus scrapes (:8000) |

## Reading the results

```bash
# Per-namespace pass/fail counts
kubectl get policyreports -A
# One namespace's failures, by policy and resource
kubectl get policyreports -n media -o json \
  | jq -r '.items[].results[]? | select(.result=="fail") | [.policy, .resources[0].kind, .resources[0].name, .message] | @tsv'
# Cluster-scoped objects (Namespaces: MS-11)
kubectl get clusterpolicyreports
# Is a policy loaded and ready?
kubectl get validatingpolicies
```

The background scan runs hourly and on every change, so a fix shows up
in the report within minutes of Argo CD syncing it.

## Testing a policy change

The Kyverno CLI (same version as the engine) is in WSL at
`~/.local/bin/kyverno`. Both commands are read-only:

```bash
# Unit tests: every policy against the fixtures
cd kubernetes/platform/security/kyverno/policies/tests && kyverno test .
# Preview against the live cluster (reads objects, evaluates locally,
# writes nothing). Add --cluster-wide-resources for Namespace rules.
cd .. && kyverno apply validatingpolicy-ms-*.yaml --cluster -t
```

CI runs these tests on every PR (`scripts/ci/kyverno-policies.sh`, in
manifest-checks) and fails if one does. It finds every `kyverno-test.yaml` and
`rendered-test.yaml` by itself, so a new test set needs no CI change.

`rendered-test.yaml` is ours, for what `kyverno test` can't do: policies on
custom kinds (it has no CRDs) and the chart's policies (not files here). It has
the same `results` list, run against the rendered policies. To run it locally:
`scripts/ci/render-apps.sh <dir> .`, then `scripts/ci/kyverno-policies.sh <dir>`.

`kyverno test .` from `policies/tests` runs every test set. Add a fixture to the set's `resources.yaml` and an
expected result to its `kyverno-test.yaml` with every new rule or edge case.
MS-10 is the exception (it needs the live cluster):

```bash
cd kubernetes/platform/security/kyverno/policies && \
  kyverno apply validatingpolicy-ms-10-netpol.yaml --cluster --cluster-wide-resources -t
```

## What blocks

These refuse a bad object instead of only reporting it: the first group since
2026-12-29, MS-11, MS-18, MS-24, MS-25 and MS-27 since 2027-01-01. They were
picked because nothing in the cluster broke them, old ReplicaSets included, and
they need no exception:

| Policy | Refuses |
|---|---|
| `ms-09-image-tag` | An image with no tag or digest, or `:latest` |
| `ms-11-psa-label` | A namespace without a Pod Security level |
| `ms-18-no-default-namespace` | A pod or Service in `default` |
| `ms-19-rbac-cluster-admin` | A new binding to `cluster-admin` |
| `ms-21-rbac-escalation` | A role with `escalate`, `bind` or `impersonate` |
| `ms-23-rbac-system-groups` | A grant to anonymous or to every logged-in user |
| `ms-24-service-exposure` | A NodePort, `externalIPs`, or a LoadBalancer without a `homelab/exposure` reason |
| `ms-25-cert-key-strength` | A cert-manager Certificate with a weak or unset key |
| `ms-27-toolbox-images` | A public network toolbox image; use `patched/nettools` |
| `disallow-host-process`, `disallow-proc-mount`, `restrict-sysctls` | Windows host processes, an unmasked `/proc`, unsafe sysctls |

- **What you see:** `kubectl` prints the policy's message. In Argo CD the app
  fails to sync with the same message, and what was running keeps running.
- **CI checks it first.** `scripts/ci/kyverno-policies.sh` (in
  `manifest-checks`) runs every policy against the rendered apps and fails the
  PR on what a `Deny` policy would refuse; `Audit` findings are listed in the PR
  comment. It reads the policies, their mode, the exceptions, the exempt
  namespaces and the Kyverno version from this app, so adding a policy or
  switching one to `Deny` needs no CI change. MS-10 needs the live cluster and
  is skipped there.
- **What is never blocked:** `kube-system`, `longhorn-system` and
  `cnpg-system` pods, and anything while Kyverno is down.
- **Debug pods** need a tag and a namespace other than `default`. For a node:
  `kubectl debug node/talos4 -n kube-system --image=busybox:1.37`.
- **New namespaces** need the label when they're created, so plain
  `kubectl create namespace` is refused. See the scratch namespace in
  `docs/runbooks/cnpg-point-in-time-restore.md` for a one-liner.
- **Argo CD** creates a namespace without the label when an app has
  `CreateNamespace=true` but neither `managedNamespaceMetadata` nor a Namespace
  file. Today that is only Loki, whose namespace comes from Alloy: on a rebuild
  Loki waits for Alloy.
- **If a rule is in the way,** set it back to `Audit` in its file (or remove
  its line in `values-policies.yaml`) and merge. In an emergency,
  `kubectl patch validatingpolicies.policies.kyverno.io <name> --type=merge -p '{"spec":{"validationActions":["Audit"]}}'`
  works straight away, but only until Argo CD's self-heal puts it back.

## Gotchas

- **Kyverno 1.20 ignores legacy `ClusterPolicy` objects.** Policies found
  online in the older format do nothing here; write CEL `ValidatingPolicy`.
- **Fail-open on purpose.** `features.forceFailurePolicyIgnore` makes every
  webhook `Ignore`, even when Enforce comes. If Kyverno is down, admission
  goes ahead and the next background scan catches anything missed.
- **If the webhook network policy is wrong**, every matched request waits
  for the webhook timeout (10s) before going ahead. Symptom: slow
  `kubectl apply`/Argo syncs. Check Hubble for drops to `kyverno` on 9443.
- **Webhook-excluded namespaces:** `kube-system`, `longhorn-system`,
  `cnpg-system` (and `kyverno`) are never in the admission path, so they can
  heal on a cold boot before Kyverno is up. They are still in the
  background-scan reports.
- **Webhook certificate.** cert-manager issues it (`certificates.yaml`).
  Renewals need no restart. A new pod stays not ready until its certificate
  matches its CA, so a bad pair stalls a rollout and the old pods keep
  serving. If a running pair goes bad, webhooks fail open: nothing is refused
  until it's fixed. Don't turn on the chart's `certManager.enabled` (reason in
  that file).
- **Bump both charts together.** `kyverno-policies` is versioned with the
  engine.
- **Reports aren't in Argo CD.** Argo CD's default `resource.exclusions`
  already skip PolicyReports and Kyverno's intermediate reports.
