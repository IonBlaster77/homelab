# Secrets: ESO and OpenBao

**Status:** researched 2026-12-29. Step 1 (ESO) live 2027-01-02. Task **#73**
in the homelab task list. Certificates are separate: [central-ca](central-ca.md).

## Goals

1. Learn Vault (OpenBao is a fork; commands and concepts carry over).
2. One central place for secrets, with rotation where it is possible.
3. Agents (Claude, Hermes) manage secrets by name **without reading values**.
4. Move from SOPS to the External Secrets Operator (ESO).
5. Free, and recoverable if the cluster is lost.

## Decision

- **cert-manager** is the CA, **OpenBao** stores secrets, **ESO** copies them
  into Kubernetes Secrets.
- **Order:** CA → ESO → OpenBao. Each step is useful on its own.
- **SOPS stays** for the Talos configs and the few secrets needed before
  OpenBao runs, including its own unlock key.

## Does an in-cluster store block startup?

No. ESO writes normal Kubernetes Secrets, which live in etcd. After a restart
apps use those even if OpenBao is down; secrets just stop updating. When the
provider can't be reached, ESO's code marks the sync failed and leaves the
Secret alone.

A rebuild from nothing is the real case. It needs OpenBao snapshots off the
cluster and the unlock key somewhere else (Bitwarden, which stays
cloud-hosted for that reason). The NAS covers losing the cluster, not fire or
theft; an encrypted copy elsewhere would.

## Today

- 70 encrypted files under `kubernetes/`, about 157 values, 28 namespaces.
- Argo CD decrypts them while rendering. Argo CD's docs "strongly caution"
  against that: values reach the repo-server and its Redis cache. Our
  network policies are the mitigation they suggest.
- Hermes can't read Kubernetes Secrets. An admin session can: it has the SOPS
  key and cluster-admin.

## Options compared

| Option | For | Against |
|---|---|---|
| **OpenBao** | Open source (MPL), unlocks itself with a local key, audit log, names-only permissions | A critical service to run |
| HashiCorp Vault | The original; free to use at home | Business licence (IBM); self-unlock needs a cloud key service or a second Vault |
| Bitwarden Secrets Manager (free) | No server to run | 3 projects, 3 machine accounts, 2 users; read access always shows values; ESO support is alpha; self-hosting needs Enterprise |
| Bitwarden password vault through ESO | Uses the current account | A pod holds the master password and serves the unlocked vault. Avoid |
| Vaultwarden | Self-hosted | No Secrets Manager; same workaround as above |
| 1Password | Most common with ESO in public labs; direct support | Paid |
| Stay on SOPS | Works, simple, common | No rotation, agents need the key, Argo CD handles values |

## What others do

Rough survey of 128 public homelab GitOps repos, by file names, 2026-12-29:

| | Repos |
|---|---|
| ESO | 79 (36 also 1Password, 23 also Vault/OpenBao, 9 also Bitwarden) |
| ESO and SOPS together | 40 |
| SOPS without ESO | 25 |
| Reloader | 82 |
| trust-manager | 14 |

- Labs run OpenBao inside the cluster, usually 3 replicas on Raft storage,
  several with the static self-unlock key.
- HashiCorp recommends a dedicated cluster "when possible", otherwise
  isolating Vault from other workloads. Ours would be that compromise.
- One lab [removed OpenBao](https://github.com/cterence/homelab-gitops/pull/1147)
  in October 2026 and went back to SOPS. No reason given.

## Findings to build on

- **Database passwords can rotate without OpenBao.** ESO's `Password`
  generator writes the CNPG Secret; the `cnpg.io/reload: "true"` label makes
  CNPG apply it. CNPG documents this. Don't also rotate the same role from
  OpenBao.
- **Apps read passwords at start**, so rotation needs a restart (Reloader).
- **Outside API keys can't be rotated** by any of these; they are only stored.
- **Use ESO's Vault provider for OpenBao.** The separate OpenBao provider is
  alpha and read-only.
- **Limit ESO:** it can read and write every Secret. Prefer a `SecretStore`
  per namespace with its own role; if a `ClusterSecretStore` is used, set
  `conditions`. Turn off CRDs we don't use, and set
  `rbac.serviceAccountTokenCreate: false`.
- **A PR can still leak a secret** by mounting it in the wrong app, so review
  and Kyverno rules stay the gate.

Tested on a temporary local OpenBao 2.7.4 (no TLS, one node, no ESO):

| Check | Result |
|---|---|
| Policy with `list`,`read` on `kv/metadata/*` and `create`,`update` on `kv/data/*` | Lists names and writes values; reading a value returns 403 |
| Restart with `seal "static"` | Unlocked by itself |
| Snapshot, change a value, restore | Old value back |

## OpenBao design notes

- 3 replicas on workers, one per node. With single-replica Longhorn volumes
  two copies can land on one node (another lab hit this), so choose storage
  deliberately.
- Three copies survive losing one worker, not two: it needs two to agree.
- Stored secrets keep working while OpenBao is down, because apps use the
  Kubernetes copy. Secrets it **mints** (short-lived database logins) don't:
  they expire. So store first; mint only once OpenBao has proven itself, with
  lifetimes longer than a repair would take.
- TLS from `homelab-internal`, full `.svc` names, `tls_auto_reload = true`.
- `seal "static"`: the key sits in the cluster, so cluster-admin can open the
  vault. That is the price of coming back alone after a power cut. Keep a
  copy in Bitwarden; snapshots are useless without it.
- Two audit devices: OpenBao stops answering if none can write.
- Snapshots to the NAS on a schedule, next to the etcd backup, and a tested
  restore.
- **Image:** upstream's `openbao-distroless` (no shell or package manager, not
  root), pinned by digest. Scanned 2027-01-02, 2.7.4: 0 findings in the base,
  3 in the program with no fix yet; the Alpine image has 12 more.
  The Helm chart starts and probes OpenBao through `/bin/sh`, which this image
  doesn't have, so that needs patching or our own StatefulSet.
- **Pin minor versions.** 2.7 dropped the built-in cloud key services and
  broke labs on an open version range.

## Plan (one PR each, health check between)

| # | Step | Done when |
|---|---|---|
| 0 | [Central CA](central-ca.md) steps 1 and 2 | OpenBao can get a trusted certificate |
| 1 | [ESO](../../kubernetes/platform/security/external-secrets/README.md), limited to its own namespace | **Done 2027-01-02.** Nothing uses it |
| 2 | ESO rotates one unimportant database's password | App reconnects after a rotation |
| 3 | OpenBao, nothing using it | Restart unlocks alone; restore from the NAS works |
| 4 | One unimportant app's secret from OpenBao | Survives OpenBao being down |
| 5 | Names-only access for agents | Agent can add a secret and not read it |
| 6 | Move the rest in small groups; SOPS copy stays until each is proven | |
| 7 | Take the SOPS key and cluster-admin away from agent sessions | Goal 3 is a lock, not a rule |

## Open questions

- ESO can be limited to one namespace, or see every Secret; nothing in between
  (3.0). One operator per namespace, or one cluster-wide? Needed before the
  second namespace. Leaning to one cluster-wide, with a store and an OpenBao
  role per namespace. Two copies in each of the 27 namespaces with SOPS Secrets
  would reserve about 6.8 GB, and their leader leases would add about 13 etcd
  writes a second to the 28 there are now (2 s default renewal). The CRDs are
  stored once either way.
- An encrypted off-site copy of the snapshots, for fire or theft: wanted, and
  where? Optional, and it doesn't hold up any step: OpenBao runs in the cluster,
  unlocks itself after a restart, and a rebuild uses the NAS snapshot plus the
  unlock key in Bitwarden.
- How often is rotation worth an app restart?
- Certificate login for Postgres instead of passwords, for apps that support it.

## Sources

- [Argo CD: secret management](https://github.com/argoproj/argo-cd/blob/master/docs/operator-manual/secret-management.md)
- [CNPG with External Secrets](https://github.com/cloudnative-pg/cloudnative-pg/blob/main/docs/src/cncf-projects/external-secrets.md)
- ESO: [security](https://github.com/external-secrets/external-secrets/blob/main/docs/guides/security-best-practices.md),
  [stability](https://github.com/external-secrets/external-secrets/blob/main/docs/introduction/stability-support.md),
  [OpenBao provider gaps](https://github.com/external-secrets/external-secrets/issues/6446),
  [Bitwarden](https://github.com/external-secrets/external-secrets/blob/main/docs/provider/bitwarden-secrets-manager.md)
- OpenBao: [static seal](https://github.com/openbao/openbao/blob/main/website/content/docs/configuration/seal/static.mdx),
  [KV permissions](https://github.com/openbao/openbao/blob/main/website/content/docs/secrets/kv/kv-v2.mdx),
  [Kubernetes checklist](https://github.com/openbao/openbao/blob/main/website/content/docs/platform/k8s/helm/run.mdx)
- [HashiCorp: Vault on Kubernetes](https://developer.hashicorp.com/vault/tutorials/kubernetes/kubernetes-reference-architecture)
- [Bitwarden Secrets Manager plans](https://bitwarden.com/help/secrets-manager-plans)
