# Expiry and silent-failure tracking

Started 2026-12-03. Goal: nothing that keeps the homelab running should be
able to expire or quietly stop working without an alert reaching a phone
well beforehand. It came out of finding that the admin `talosconfig` and
`kubeconfig` expire on 2027-01-22 and nothing was tracking them
([runbook](../runbooks/client-cert-renewal.md)).

## Inventory (checked 2026-12-03)

### Things with an expiry date

| Item | Expires | Renews itself? | Alert today? | Action |
|---|---|---|---|---|
| Admin talosconfig client cert | **2027-01-22** | No | No | Renew now; `scripts/renew-client-certs.sh`; track (phase 1) |
| Admin kubeconfig client cert | **2027-01-22** | No | No | Same |
| Talos CA, Kubernetes CA | 2036-01-20 | No | No | Track (phase 1); rotation is a 2035 problem |
| `jupitertech-wildcard` (Let's Encrypt, DNS-01 via Cloudflare) | 2027-02-19 | Yes, cert-manager (renewal 2027-01-20) | Yes: `CertificateExpiringSoon` (<14 d), `CertificateNotReady` | None. Let's Encrypt no longer emails expiry warnings, so this alert is the only signal |
| Barman Cloud plugin certs (cert-manager, self-signed) | 2027-01-22 | Yes, cert-manager | Yes, same alerts | None |
| CNPG `*-db-server` / `*-db-replication` certs (14 clusters) | 2026-12-31 to 2027-02-26 | Yes, CNPG operator (90 d) | **No** | Alert on any TLS Secret <7 d (phase 1) |
| Kyverno, Longhorn, Hubble webhook/mTLS certs | 2027-04 to 2036 | Yes, their operators | **No** | Same |
| Domain `jupitertech.net` (Cloudflare Registrar) | 2027-04-12 | Auto-renew, **if the card on file works** | No | RDAP check (phase 1); keep the payment card current |
| Cloudflare API token (cert-manager DNS-01) | Never (`expires_on: null`) | n/a | `CertificateNotReady` fires if it's revoked | None |
| Cloudflare tunnel token | Never | n/a | `CloudflareTunnelDown` | None |
| GitHub fine-grained PAT "WSL CC RW PAT" (admin host `gh`) | 2027-03-02 | No | No | Track (phase 1) |
| Argo CD `claude-code` API key (issued 2026-08-02) | Never (no `exp`) | n/a | n/a | None. Revoke it by hand if the admin host is ever lost |
| SOPS age key | Never | n/a | n/a | Single recipient. Backed up in Bitwarden; the public key matched 2026-12-03 |

### Things that fail silently (no date, just stop)

| Item | State 2026-12-03 | Alert today? | Action |
|---|---|---|---|
| **Alert delivery itself** | Every alert goes to Matrix **inside the cluster**. `Watchdog` goes to the `null` receiver | **No.** If the cluster, Matrix or Alertmanager is down, nothing is sent and nothing says so | **Dead man's switch (phase 2). Biggest gap.** |
| CNPG Barman backups (13 namespaces) → RustFS | Newest 1–10 h old | Only `LastFailedArchiveTime` and `WALArchiveBacklog`. Nothing fires if scheduled backups **stop** | `BarmanBackupTooOld` > 26 h (phase 3) |
| Longhorn recurring backups → NAS (`nfs://10.77.20.20/volume1/longhorn-backups`) | Target available. 3 volumes > 48 h old (paperclip-data 91 h, arr-dashboard-test-225 162 h, prometheus-db 281 h) | Only `LonghornBackupFailed` (failed, not missing) | `LonghornBackupTooOld` per volume, with an opt-out label for scratch volumes (phase 3) |
| etcd snapshots | **None found.** No CronJob, and Talos API access from pods (`kubernetesTalosAPIAccess`) is off | No | Daily `talosctl etcd snapshot` (phase 4) |
| Off-site copies | **None.** RustFS (holds every CNPG backup) is on Longhorn; Longhorn backs up to the NAS in the same house. Forgejo private repos aren't mirrored (`docs/projects/forgejo.md`) | n/a | Phase 5 |
| Restores | Never tested on a schedule | n/a | Monthly restore test (phase 3) |
| Disk health (nodes, NAS) | Manual SMART reads (`smart-talos*.txt`, Nov 2026) | No | Later: smartctl exporter or NAS SNMP |
| UPS battery | See `ups-rack-migration.md` | ? | Later: NUT exporter, battery-replace date in phase 1's list |

## Plan (one PR each, health check between)

1. **`expiry-exporter`** (`kubernetes/platform/observability/monitoring/`,
   stdlib Python, the same pattern as `image-update-exporter`). Exports
   `expiry_timestamp_seconds{item, kind, runbook}` from:
   - a ConfigMap of hand-tracked dates: the PAT, the payment card month,
     the UPS battery;
   - live RDAP for `jupitertech.net`;
   - every `kubernetes.io/tls` Secret in the cluster (read-only RBAC on
     Secrets of that type);
   - the client-cert dates. `renew-client-certs.sh` writes them to a
     ConfigMap that Argo CD ignores, so a renewal updates the alert by itself.

   Alerts: warning at 30 days, critical at 7 days, and critical if the
   exporter's last run is over 2 h old.
2. **Dead man's switch.** Route `Watchdog` to an external heartbeat service
   (healthchecks.io free tier, or Uptime Kuma on something outside the
   cluster) that alerts your phone directly (push, email) when the heartbeat
   stops. This is the only item here that still works when the cluster
   doesn't.
3. **Backup freshness alerts** (`BarmanBackupTooOld`, `LonghornBackupTooOld`)
   and a monthly CNPG restore test into a throwaway cluster
   ([`cnpg-point-in-time-restore.md`](../runbooks/cnpg-point-in-time-restore.md)).
4. **etcd snapshots.** Turn on `machine.features.kubernetesTalosAPIAccess`
   with role `os:etcd:backup` for one namespace, then a daily CronJob runs
   `talosctl etcd snapshot` to the NAS. Talos machine config change: apply
   one node at a time.
5. **Off-site copy.** The cheapest wide one is NAS → cloud (Synology Hyper
   Backup to B2/R2) of `longhorn-backups`. Because RustFS is a Longhorn
   volume, that also takes every CNPG backup off-site. Alternatively, a
   second Barman ObjectStore in R2/B2, as `agent-observability.md` defers.

## Periodic manual checks (until phase 1 covers them)

- Monthly: `scripts/renew-client-certs.sh --check`.
- Before 2027-03-02: new GitHub PAT; update `gh` on the admin host.
- Before 2027-04-12: Cloudflare Registrar auto-renew is on and the card is valid.
- Whenever the age key changes: update Bitwarden the same day.
