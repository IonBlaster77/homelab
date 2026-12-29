# trust-manager

Copies the homelab's internal **root certificate** into every namespace, as
ConfigMap `homelab-internal-root` (key `ca.crt`). Apps mount it to check
certificates issued by `homelab-internal`
([central-ca](../../../../docs/projects/central-ca.md)). It's the job Group
Policy does in a Windows domain. Public certificates don't need it.

| | |
|---|---|
| **Namespace** | `trust-manager`, its own: it can read every Secret in its trust namespace, and `cert-manager` holds the signing CA key |
| **Writes** | ConfigMaps in all namespaces (its ClusterRole); no Secrets |
| **If it's down** | Nothing breaks: the ConfigMaps stay. New namespaces don't get one until it's back |

| File | Purpose |
|---|---|
| `bundle.yaml` | The root certificate and where it goes |
| `values.yaml` | Chart settings |
| `kustomization.yaml` | Chart, plus patches: P-384 key, liveness probe, no pruning of the CRD |
| `supply-chain/` | Recipe for the patched image we run ([image-patching](../../../../docs/projects/image-patching.md)) |
| `networkpolicy.yaml` | Default deny; API server and Prometheus only |

## Use it in an app

```yaml
volumes:
  - name: internal-root
    configMap:
      name: homelab-internal-root
```

For Postgres: `sslmode=verify-full` and `sslrootcert=<mount>/ca.crt`, with the
full `.svc` host name.

## Replace the root

Follow [the runbook](../../../../docs/runbooks/internal-ca.md): publish the old
and the new root together until every certificate is reissued.

Deleting the Bundle deletes every copy, so it and the CRD are never pruned.
