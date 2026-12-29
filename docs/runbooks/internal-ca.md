# Internal CA: create, renew, recover

Design: [central-ca](../projects/central-ca.md). Script:
`scripts/internal-ca.sh`. Run it yourself in a terminal, not through an
agent: it asks for the root key's passphrase.

| Piece | Lives in | Lasts |
|---|---|---|
| Root key `root.key.enc` (encrypted) and its passphrase | Bitwarden, plus one offline copy | 10 years |
| Root certificate `root.crt` (public) | Same, and Git from step 2 | 10 years |
| Signing CA | Secret `cert-manager/homelab-internal-ca` | 2 years |

## Create (once)

1. `scripts/internal-ca.sh root`, with a generated passphrase of 16+
   characters.
2. Save `~/homelab-ca/root.key.enc`, `root.crt` and the passphrase in
   Bitwarden. Make an offline copy.
3. `scripts/internal-ca.sh signing`. It checks the new CA's limits and only
   then stores it in the cluster.
4. Check the Bitwarden copy opens (it asks for the passphrase):
   `openssl pkey -in <downloaded root.key.enc> -noout`
5. Delete `~/homelab-ca/root.key.enc`. Keep `root.crt`.
6. Merge the `homelab-internal` ClusterIssuer, then
   `kubectl get clusterissuer homelab-internal` shows Ready.

## Renew the signing CA (90 days before it expires, or if it leaked)

Certificates last 90 days and stop working the moment the signing CA expires,
even if they have time left.
The root needs the same: replace it 2 years early. Both deadlines are in
`configmap-expiry-items.yaml` and alert 30 days ahead.

cert-manager doesn't do this, and doesn't reissue certificates when it
changes.

1. Restore `root.key.enc` and `root.crt` to `~/homelab-ca`.
2. `scripts/internal-ca.sh signing --replace`
3. Reissue every certificate from it, one app at a time:
   `cmctl renew -n <namespace> <certificate>`
4. Update the `renew-by` expiry item and delete `root.key.enc` again.

Clients trust the root, so they need no change. After a **leak**, the old
signing CA still verifies until it expires: there is no revocation here. If
that matters, replace the root too.

## Replace the root

1. Move `~/homelab-ca` aside, then `scripts/internal-ca.sh root`.
2. Publish **both** roots in the trust bundle and restart the clients.
3. `signing --replace`, reissue everything.
4. Remove the old root from the bundle.

## Lost

- **Signing CA Secret:** renew it as above. Issued certificates keep working.
- **Root key:** existing certificates work until the signing CA expires.
  Replace the root before then.
