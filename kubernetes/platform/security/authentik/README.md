# Authentik

The homelab's identity provider. It is the login in front of the Longhorn UI,
and **Cloudflare Access uses it (OIDC) for remote logins.** Opening any public `*.jupitertech.net`
hostname from outside the house goes Cloudflare Access → Authentik login →
back to the app. On the LAN, AdGuard points hostnames straight at the
Gateway, so Authentik is only involved for apps that use it themselves.

| | |
|---|---|
| **URL** | https://auth.jupitertech.net (cloudflared routes it straight here, skipping the Gateway; Access *Bypass* policy) |
| **Chart** | [`authentik`](https://github.com/goauthentik/helm/tree/main/charts/authentik) from `charts.goauthentik.io`, version pinned in `app.yaml` |
| **Namespace** | `authentik` |
| **Storage** | `authentik-db-*`, 2 × 5Gi Longhorn (`longhorn-nvme`), owned by the CNPG `Cluster`: users, MFA, providers, the Cloudflare OIDC client |
| **Depends on** | CloudNativePG, Longhorn, cloudflared, the sops-kustomize plugin |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application with two sources: the chart, and this folder. Uses Server-Side Apply |
| `values.yaml` | External Postgres, secret wiring, 2 server replicas (spread across nodes), 1 worker, metrics |
| `kustomization.yaml` | Lists this folder's own manifests |
| `namespace.yaml` | The `authentik` namespace |
| `serviceaccount-authentik-server.yaml` | The server pods' own ServiceAccount: no RBAC, no token (the server never calls the Kubernetes API; outpost management runs in the worker, on the chart's `authentik` account) |
| `secret-authentik.sops.yaml` | `authentik-secret`: Authentik's secret key (SOPS/age encrypted) |
| `cluster-authentik-db.yaml`, `podmonitor-authentik-db.yaml`, `secret-authentik-db.sops.yaml` | Its PostgreSQL (CNPG, 2 instances) and metrics |
| `httproute.yaml`, `referencegrant.yaml` | `auth.jupitertech.net` via the Gateway, for LAN access (remote access arrives through cloudflared directly) |
| `configmap-blueprint-longhorn.yaml` | Blueprint: the Longhorn login (proxy provider, application, admins only, embedded outpost). It lists every proxy provider on the outpost, so add new ones there |
| `configmap-blueprint-langfuse.yaml`, `secret-oidc-langfuse.sops.yaml` | Blueprint: the Langfuse login (OIDC provider, application, admins only) and its client secret, which `values.yaml` hands to the worker |
| `service-ldap.yaml`, `service-radius.yaml` | LoadBalancers on 10.77.20.61 (LDAP) and .62 (RADIUS), for outposts that don't exist yet |
| `networkpolicy.yaml` | Default deny, plus what each part connects to. Its header has the emergency undo |

## Gotchas

- **A new app that signs in through Authentik needs two rules:** its own
  egress to the Authentik server pods on 9000, and an entry in
  `networkpolicy.yaml` here. Without the first, the Gateway answers 403 when
  the app calls `auth.jupitertech.net`. A new outpost or an SMTP server needs
  a rule here too.

- **Blueprints may only add apps.** CI fails a blueprint that touches users,
  groups, login flows, MFA or anything else beyond an app, its login settings
  and who can use it (`scripts/ci/authentik-blueprints.py`). If a change really
  needs more, list it in `scripts/ci/authentik-blueprint-exceptions.txt`.
- **Remote access depends on this, by design.** Every remote login must be
  Authentik username + password + 2FA. There is deliberately **no fallback
  login method** (no Cloudflare Access One-time PIN or email code), because
  any fallback would bypass both factors. If Authentik is down, new remote
  logins to every public hostname fail (existing Cloudflare Access sessions
  last until they expire); fix it from the LAN. Make Authentik itself more
  resilient rather than adding another way in.
- **`auth.` must not sit behind Cloudflare Access.** Access would need
  Authentik to log you into Authentik. That's why it has a Bypass policy and
  its own cloudflared route.
- **Never let Argo CD prune `cluster-authentik-db.yaml`.** The database
  volumes belong to that `Cluster`; deleting it deletes them. There are no
  database-native backups yet, only the Longhorn NAS backups.
- **Don't rotate `AUTHENTIK_SECRET_KEY`** casually: it invalidates sessions
  and signed tokens.
- **The LDAP/RADIUS Services select nothing yet.** Create outposts named
  exactly `ldap` and `radius` in the Authentik UI first; the header of
  `service-ldap.yaml` has the steps.
