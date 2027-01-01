# Central internal CA

**Status:** approved 2026-12-29. Step 1 live since 2026-12-29, step 2 since 2026-12-30.
Step 3 live since 2026-12-30 on all 18 databases (Paperclip's is paused and picks
its certificate up when it resumes). Step 4 live since 2026-12-31 on all 18.
Step 5 started 2026-12-31: Bazarr, Kea, Grafana, Streamystats, arr-dashboard,
Prowlarr, Radarr, Seerr, Langfuse, Forgejo, Home Assistant, Nextcloud, Matrix,
Authentik and Harbor (Atlas already did it), finished 2027-01-01. Paperclip's
settings are in, untested while it's parked. Left: Sonarr (4 has no setting for it; 5 does).
Step 7 live since 2027-01-01, report-only (MS-28, MS-29). Step 6 (Kyverno) prepared 2027-01-01, not live until its PR merges. Task **#67** in the
homelab task list. Proposed 2026-12-04, corrected 2026-12-29 after research
and local tests (see [What changed](#what-changed-on-2026-12-29)).
Secrets (ESO, OpenBao) are a separate project:
[secrets-management](secrets-management.md).

cert-manager runs every internal certificate it can. One internal CA signs
the **server** certificates, so clients can check who they are talking to.
Certificates that act as a **login** keep a CA of their own.

This uses cert-manager's built-in `CA` issuer type. It needs no reinstall or
feature flag, only an issuer object and a signing key. It wasn't set up
earlier because cert-manager was first deployed for one job, the Let's
Encrypt wildcard.

## Why

It came out of the NSA advisory PP-26-4956 (Dec 2026) review, which added
Kyverno MS-25/MS-26 ([manifest-standards](manifest-standards.md)) and the
cert-inventory exporter (`kubernetes/platform/observability/monitoring/`).

| Finding (2026-12-29) | Detail |
|---|---|
| Many small CAs | One per CNPG cluster (18), `hubble-ca`, and several self-signed issuers |
| Weak keys | 43 on the Homepage "Weak certificates" card: 36 CNPG and 1 CNPG webhook (P-256), 4 Kyverno/Longhorn webhook (RSA 2048), 2 Kubernetes/Talos API |
| **Nothing verifies** | No Postgres client checks the server: `sslmode=require` or the libpq default `prefer`. Internal TLS stops eavesdropping, not impersonation |

Stronger keys on certificates nobody checks change little. Checking needs
every client to trust the right CA, which is easy with one root.

It doesn't give post-quantum key exchange (a TLS setting on each server) and
doesn't touch public names (Let's Encrypt stays).

## Design

```
offline root CA (P-384, 10 y, never in the cluster)
  └─ signing CA (P-384, 2 y, restricted)      Secret homelab-internal-ca in cert-manager
       └─ ClusterIssuer homelab-internal       cert-manager issues, renews, rotates
            ├─ CNPG server certificates (18)
            ├─ OpenBao (when it exists)
            └─ Argo CD and Longhorn LAN addresses
trust-manager Bundle → ConfigMap with the root in every namespace

separate CAs, also run by cert-manager or the app: anything used as a login
  CNPG client CA (one per cluster), Hubble mTLS, Barman plugin mTLS
```

- **Root:** made with `scripts/internal-ca.sh`, `pathlen:1`. The key is
  passphrase-encrypted, stored in Bitwarden plus an offline copy, and used
  only to sign signing CAs. An admin runs the script; agents never handle
  the root key or its passphrase.
- **Signing CA restrictions**, enforced by the client, so they hold even if
  the key leaks:
  - `extendedKeyUsage: serverAuth`: it can't make login certificates.
  - Name constraints: only `.svc`, `.svc.cluster.local`, the server VLAN and
    loopback. It can't sign for `jupitertech.net` or anything public.
  - `pathlen:0`: it can't create further CAs.
- **Where the signing key lives:** a Secret created by the script, not in
  Git. The repo is public and SOPS still uses one X25519 age recipient
  (task #68). etcd is encrypted at rest and in the hourly backup. If lost,
  sign a new one from the root.
- **trust-manager:** publishes the **root only**, from a fixed copy in Git,
  never from an issued Secret. cert-manager's docs warn that following the
  Secret drops the old root the moment a new one appears. When the root
  changes, publish old and new together until every certificate is reissued.
- **Leaf defaults:** ECDSA P-384, `rotationPolicy: Always`, 90 days,
  renewed 30 days before expiry (`renewBefore: 720h`), `usages: [server auth]`.

### Rules for certificates from `homelab-internal`

- Full names only (`atlas-db-rw.atlas.svc`, `….svc.cluster.local`). One short
  name (`atlas-db-rw`) in the list makes clients refuse the whole
  certificate.
- Server certificates only.
- Never use its root as a **client** CA (CNPG `clientCASecret` and similar).

## Which certificates move

| Certificates | Plan |
|---|---|
| CNPG server (18) | `homelab-internal` |
| CNPG replication logins (18) | Own CA per cluster. P-384 on all 18 since 2026-12-31 (CNPG 1.31 makes P-384 for new clusters only; deleting the old Secrets made it issue new ones) |
| MCP servers Hermes calls | `homelab-internal`: infra-mcp first |
| Argo CD and Longhorn LAN addresses | `homelab-internal`, optional |
| Prometheus operator webhook | Already cert-manager; leave |
| Kyverno webhooks (2) | **Its own** small CA from cert-manager (`kyverno/certificates.yaml`). Kyverno refuses a certificate file with the signing CA attached, so `homelab-internal` can't be used. Not the chart's `certManager.enabled`: on a running install it leaves a certificate that doesn't match its CA (tested) |
| CNPG operator webhook | Only through a setting meant for another installer (`WEBHOOK_CERT_DIR`). Leave |
| Hubble, Barman plugin | Already cert-manager. mTLS logins: keep their own CAs |
| Longhorn webhook (2) | Longhorn always makes its own. Can't move |
| Kubernetes and Talos APIs | Talos owns them; recovery must not depend on cert-manager |

## Plan (one PR each, health check between)

| # | Step | Verify | Risk |
|---|---|---|---|
| 1 | Admin runs `scripts/internal-ca.sh`; then ClusterIssuer `homelab-internal`. Nothing uses it yet | Issuer Ready; a test certificate verifies against the root; a public name, a short name and a login certificate are refused | None: no consumers |
| 2 | trust-manager + `Bundle` with the root; root and signing CA in the expiry items | ConfigMap in every namespace, root only | Low |
| 3 | CNPG server certificates, one cluster at a time, least important first. Fresh backups first. Label the Secret `cnpg.io/reload` | Cluster healthy, replica streaming, app connects, `cert_inventory_*` shows P-384 | Medium |
| 4 | CNPG replication logins to P-384, with `scripts/ops/cnpg-reissue-logins.sh`, one cluster at a time | Replica streaming after the reissue; expect brief connection errors, no restart | Medium |
| 5 | Clients to `sslmode=verify-full`, one app per PR. CNPG's generated `host` is a short name, so set the full one. Settings per driver: [trust-manager](../../kubernetes/platform/security/trust-manager/README.md#postgres-by-driver) | App healthy; a wrong CA and the short name fail | Medium |
| 6 | Kyverno webhooks to cert-manager | Policies still answer; dry runs refused as before | Medium: webhooks |
| 7 | Kyverno rules (Audit first): `homelab-internal` is for server certificates with full names, and every CNPG cluster sets `serverTLSSecret` | Reports, Homepage card | None |
| 8 | Optional: step-ca under the same root for LAN devices. Let's Encrypt may be simpler, since devices already trust it | | Low |

## Risks

- **One signing key covers many servers.** Mitigated by the restrictions, the
  off-cluster root, short lifetimes and the runbook.
- **cert-manager doesn't rotate a CA issuer's own certificate**, doesn't
  reissue leaves when it changes, and will issue leaves that outlive it. The
  expiry items and the runbook (`docs/runbooks/internal-ca.md`, added with
  step 1) cover that.
- **Any namespace that can create a `Certificate` can use a ClusterIssuer.**
  Here that means Argo CD and admins; Kyverno MS-28
  reports names outside the Certificate's own namespace (Audit, so it doesn't
  refuse them yet).
- **Bootstrap order:** clusters wait for cert-manager and the signing CA.
- **Losing the root key** means a new root and new trust everywhere.

## What changed on 2026-12-29

Checked with throwaway certificates and OpenSSL 3.5:

| 2026-12-04 plan | Test | Now |
|---|---|---|
| Central CA also signs CNPG replication logins | A `CN=streaming_replica` certificate was **accepted**; CNPG's fixed `pg_hba` rule would let it into all 18 databases | Login CAs stay per cluster; signing CA is server-only (same certificate **refused**) |
| Name constraints plus short names in the certificate | **Refused**: permitted subtree violation | Full names only |
| `pathlen:0`, no thought for charts wanting a sub-CA | Chain **refused**: path length exceeded | Kyverno uses its own issuer |
| Hubble and Barman move to the central CA | Not tested. Both use certificates as logins, and Hubble's names end in `cilium.io` | They keep their own CAs |

## Options considered

| Option | Why not |
|---|---|
| step-ca | One more stateful service, and cert-manager would still request from it. Can be added later under the same root |
| OpenBao / Vault as the CA | OpenBao needs a certificate to start, so each would wait for the other in a rebuild. Can sign later under the same root |
| EJBCA and similar | Far too heavy |
| Per-cluster CAs only | Fixes key sizes, but clients still can't verify with one root |

## Sources

- [cert-manager: CA issuer](https://cert-manager.io/docs/configuration/ca/)
  (warns that it is for people who plan rotation, trust and recovery)
- [trust-manager](https://cert-manager.io/docs/trust/trust-manager/)
- [CNPG: certificates](https://github.com/cloudnative-pg/cloudnative-pg/blob/main/docs/src/certificates.md)
  (names shared CAs as a concern; its example uses separate server and client CAs)
- [OpenBao: PKI considerations](https://github.com/openbao/openbao/blob/main/website/content/docs/secrets/pki/considerations.mdx)
  (root outside, short-lived intermediate inside)
