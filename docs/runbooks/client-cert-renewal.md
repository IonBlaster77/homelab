# Admin client certificates: renewal and recovery

The admin `talosconfig` and `kubeconfig` on the WSL admin host each carry a
client certificate that is valid for **one year**. Nothing renews them on its
own. When they expire, the cluster and Argo CD keep running (Argo syncs Git
with its own in-cluster ServiceAccount), but `talosctl` and `kubectl` stop
working for people and for Claude. That means no Talos upgrades, no node
reboots, no etcd work, no `patch-image` runs and no debugging.

Related: [`expiry-and-drift-tracking.md`](../projects/expiry-and-drift-tracking.md),
[`bootstrap.md`](bootstrap.md),
Talos docs: [`talosctl config new`](https://www.talos.dev/latest/reference/cli/#talosctl-config-new),
[`talosctl gen secrets`](https://www.talos.dev/latest/reference/cli/#talosctl-gen-secrets).

| | Valid until | Signed by | Renew with |
|---|---|---|---|
| `~/.talos/config` (role `os:admin`) | 2027-12-03 (renewed 2026-12-03) | Talos CA (until 2036-01-20) | `talosctl config new` |
| `$KUBECONFIG` (on the admin host: `~/homelab/talos building ground/kubeconfig`; `system:masters`, CN `admin`) | 2027-12-03 (renewed 2026-12-03) | Kubernetes CA (until 2036-01-20) | `talosctl kubeconfig` |
| Talos CA and Kubernetes CA | 2036-01-20 | (self-signed) | Talos CA rotation. Not covered here |

Check the dates at any time:

```bash
yq '.contexts[.context].crt' ~/.talos/config | base64 -d | openssl x509 -noout -enddate
kubectl config view --raw -o jsonpath='{.users[0].user.client-certificate-data}' | base64 -d | openssl x509 -noout -enddate
```

Only the client certificates expire here. Talos renews its own server
certificates, the kubelet's and the API server's.

## A. Routine renewal (certificates still valid)

Do this whenever less than 60 days are left. It takes about two minutes and
causes no downtime. `scripts/renew-client-certs.sh` runs the same steps,
checks the result and keeps backups.

1. **Back up both files.** Renewing does not revoke the old certificates, so
   the backups stay usable until they expire.

   ```bash
   ts=$(date +%Y%m%d)
   cp ~/.talos/config ~/.talos/config.bak-$ts
   kc=${KUBECONFIG:-$HOME/.kube/config}   # the admin host sets KUBECONFIG
   cp "$kc" "$kc.bak-$ts"
   ```

2. **New talosconfig.** `talosctl config new` asks the cluster to sign a new
   `os:admin` certificate (the current one must still be valid). The new file
   has no endpoints or nodes, so copy them over:

   ```bash
   talosctl config new /tmp/talosconfig.new --roles os:admin --crt-ttl 8760h
   ctx=$(yq '.context' /tmp/talosconfig.new)
   yq -i ".contexts[\"$ctx\"].endpoints = [\"10.77.20.10\"] | .contexts[\"$ctx\"].nodes = [\"10.77.20.11\"]" /tmp/talosconfig.new
   talosctl --talosconfig /tmp/talosconfig.new version --short   # must show the server version
   install -m 600 /tmp/talosconfig.new ~/.talos/config && rm /tmp/talosconfig.new
   ```

3. **New kubeconfig.** Talos signs a fresh one-year admin kubeconfig:

   ```bash
   talosctl kubeconfig "${KUBECONFIG:-$HOME/.kube/config}" --force --merge=false
   kubectl get nodes                                             # must list all 6 nodes
   ```

4. Check both expiry dates (commands above). Update the table at the top of
   this file and the entry in `expiry-and-drift-tracking.md`. Then publish
   the new dates for the Homepage card and the alerts:
   `scripts/renew-client-certs.sh --report`. The script does this itself
   after a renewal.

## B. Recovery (certificates already expired)

If `talosctl` fails with `certificate has expired`, step A no longer works:
the cluster won't sign for an expired client. Sign a new talosconfig
**offline** from the Talos CA instead. The CA private keys are in the
SOPS-encrypted `talos/controlplane.yaml` in this repo.

You need:

- this repo (GitHub, or any clone);
- the SOPS age key. It's at `~/.config/sops/age/keys.txt` on the admin host
  and backed up in Bitwarden ("SOPS AGE Encryption Keys"). Public key:
  `age1kutgmk5ml0lwf4u53h9um8nfdtjdzgftalpxwlwt2zt63h5l450qeyp7zm`;
- `sops`, `yq` and a `talosctl` matching the cluster's minor version.

Steps:

1. Work in a private temporary directory and delete it at the end. It will
   briefly hold the CA private keys.

   ```bash
   umask 077; work=$(mktemp -d); cd "$work"
   export SOPS_AGE_KEY_FILE=~/.config/sops/age/keys.txt   # or restore it from Bitwarden first
   ```

2. Decrypt the control plane config and build a secrets bundle from it:

   ```bash
   sops -d --input-type yaml --output-type yaml <repo>/talos/controlplane.yaml \
     | yq 'select(.machine)' > controlplane.yaml
   talosctl gen secrets --from-controlplane-config controlplane.yaml -o secrets.yaml
   ```

3. Generate only a talosconfig from that bundle. The cluster name and
   endpoint don't matter for a talosconfig; set the endpoints by hand after:

   ```bash
   talosctl gen config homelab https://10.77.20.10:6443 \
     --with-secrets secrets.yaml --output-types talosconfig -o talosconfig
   ctx=$(yq '.context' talosconfig)
   yq -i ".contexts[\"$ctx\"].endpoints = [\"10.77.20.10\"] | .contexts[\"$ctx\"].nodes = [\"10.77.20.11\"]" talosconfig
   talosctl --talosconfig talosconfig version --short
   ```

4. Install it, then get a new kubeconfig as in step A3:

   ```bash
   install -m 600 talosconfig ~/.talos/config
   talosctl kubeconfig "${KUBECONFIG:-$HOME/.kube/config}" --force --merge=false && kubectl get nodes
   ```

5. Clean up: `cd ~ && rm -rf "$work"`. Then do step A4.

Verified 2026-12-03 (read-only check): the age key decrypts
`talos/controlplane.yaml`; the CA certificates in it are the ones the live
cluster uses (SHA-256 fingerprints match, Talos and Kubernetes); and both
CA private keys are there.

## C. If the age key is gone too

Without the age key, none of the SOPS files in this repo can be decrypted,
including the Talos CA. The cluster keeps running and Argo CD keeps syncing,
but nobody can get new admin credentials. Before that happens:

- Keep the Bitwarden copy current. If the age key is ever rotated, update it
  the same day.
- Any node's machine config still holds the CA. Talos doesn't serve it to an
  unauthenticated client, though, so this is no way back without credentials.
