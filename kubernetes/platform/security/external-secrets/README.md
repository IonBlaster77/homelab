# External Secrets Operator

Keeps Kubernetes Secrets in step with a secret store (OpenBao, later), or
generates them, such as a database password that changes on a schedule. Plan and
reasons: [secrets-management](../../../../docs/projects/secrets-management.md).

**Nothing uses it yet.** SOPS still provides every app's Secrets.

| | |
|---|---|
| **Runs** | The operator and its webhook, two pods each on different workers. One operator works, the other takes over if it dies |
| **If it's down** | Nothing breaks: Secrets it wrote stay, they just stop updating. ExternalSecrets and SecretStores can't be created or changed until the webhook is back |

## What it can reach

| | |
|---|---|
| **Namespaces** | Its own only (`scopedNamespace`), through a Role. It can't read or write any app's Secrets |
| **Service account tokens** | None |
| **Cross-namespace kinds** | Off: ClusterSecretStore, ClusterExternalSecret, ClusterGenerator, ClusterPushSecret |
| **Copying Secrets out to a store** | Off (PushSecret) |
| **Network** | The API server, and Prometheus scrapes. No store until there is one |

An ExternalSecret in any other namespace is accepted but ignored: it gets no
status and no Secret.

`scopedNamespace` takes **one** namespace. Serving several means either one
operator per namespace, or a cluster-wide one that can read every Secret (it
watches Secrets, and the watch can't be limited to a list of namespaces). Decide
that before the second namespace.

| File | Purpose |
|---|---|
| `values.yaml` | Chart settings, mostly the limits above |
| `kustomization.yaml` | Chart, plus patches: full names only in the webhook certificate, no pruning of the CRDs |
| `networkpolicy.yaml` | Default deny; API server and Prometheus only |

## Removing it

Deleting an ExternalSecret deletes the Secret it owns, and deleting a CRD deletes
every ExternalSecret. So the CRDs are never pruned: once apps use this, give them
another source for their Secrets first, then delete the CRDs by hand.
