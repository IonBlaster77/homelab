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

### Postgres, by driver

Always the full `.svc.cluster.local` host name: the certificates have no short
names, and CNPG's `host` and `uri` keys use one (`fqdn-uri` doesn't).

| Driver | Settings | Used by |
|---|---|---|
| libpq (psql, psycopg2, PHP) | `PGSSLMODE=verify-full`, `PGSSLROOTCERT=<mount>/ca.crt` | Bazarr, Home Assistant, Nextcloud (and `dbhost` in its config), Kea's schema step |
| Synapse | `sslMode: verify-full` in the chart, and `database.args.sslrootcert` under `additional`: the chart sets `system` (public CAs), which refuses ours | Matrix |
| Matrix Authentication Service | `sslMode: verify-full`, `database.ssl_ca_file` under `additional` | Matrix |
| Authentik | `sslmode: verify-full`, `sslrootcert` under `authentik.postgresql` | Authentik |
| Harbor | `database.external.sslmode: verify-full`, `PGSSLROOTCERT` on core, jobservice and exporter (Kustomize patch: the chart has no CA setting for an external database) | Harbor |
| Forgejo | `SSL_MODE: verify-full`, `PGSSLROOTCERT` | Forgejo |
| Prisma (its own engine) | `?sslmode=require&sslaccept=strict&sslcert=<mount>/ca.crt` | Langfuse |
| Kea | `"ssl-mode": "verify-full"`, `"trust-anchor"` | Kea |
| Grafana | `ssl_mode: verify-full`, `ca_cert_path` | Grafana |
| Radarr, Prowlarr (Npgsql) | `<APP>__POSTGRES__MAINDBCONNECTIONSTRING` and `LOGDBCONNECTIONSTRING` with `SSL Mode=VerifyFull;Root Certificate=<mount>/ca.crt`; remove the separate `HOST` and other settings | Radarr, Prowlarr |
| Seerr | `DB_USE_SSL=true`, `DB_SSL_CA_FILE` | Seerr |
| Node and Bun (`pg`, `postgres.js`) | `?sslmode=verify-full` on the URL, `NODE_EXTRA_CA_CERTS=<mount>/ca.crt` | Streamystats, arr-dashboard, Paperclip |

Don't put `sslrootcert` in a `postgres.js` URL: it sends the setting to the
server, which refuses it. After replacing the root, restart these apps: some
read the file only at startup.

## Replace the root

Follow [the runbook](../../../../docs/runbooks/internal-ca.md): publish the old
and the new root together until every certificate is reissued.

Deleting the Bundle deletes every copy, so it and the CRD are never pruned.
