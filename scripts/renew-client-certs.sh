#!/usr/bin/env bash
# Renew the admin talosconfig and kubeconfig client certificates (one-year TTL)
# while the current ones are still valid. Runbook:
# docs/runbooks/client-cert-renewal.md (section A; section B covers recovery
# after expiry).
#
#   scripts/renew-client-certs.sh            # renew if < 60 days left
#   scripts/renew-client-certs.sh --force    # renew now
#   scripts/renew-client-certs.sh --check    # print days left, change nothing
#
# Backups stay next to the originals as *.bak-YYYYMMDD; renewing doesn't
# revoke the old certificates. Needs talosctl, kubectl, yq, openssl.
set -euo pipefail

TALOSCONFIG_PATH=${TALOSCONFIG:-$HOME/.talos/config}
KUBECONFIG_PATH=${KUBECONFIG:-$HOME/.kube/config}
ENDPOINTS=${TALOS_ENDPOINTS:-10.77.20.10}
NODES=${TALOS_NODES:-10.77.20.11}
EXPECTED_NODES=${EXPECTED_NODES:-6}
THRESHOLD_DAYS=${THRESHOLD_DAYS:-60}

mode=${1:-}
die() { echo "error: $*" >&2; exit 1; }
for b in talosctl kubectl yq openssl; do command -v "$b" >/dev/null || die "$b not found"; done

days_left() { # PEM on stdin
  local end; end=$(openssl x509 -noout -enddate | cut -d= -f2)
  echo $(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 ))
}
talos_days() { yq '.contexts[.context].crt' "$TALOSCONFIG_PATH" | base64 -d | days_left; }
kube_days() { KUBECONFIG=$KUBECONFIG_PATH kubectl config view --raw --minify -o jsonpath='{.users[0].user.client-certificate-data}' | base64 -d | days_left; }

t=$(talos_days); k=$(kube_days)
echo "talosconfig: $t days left; kubeconfig: $k days left"
[ "$mode" = "--check" ] && exit 0
if [ "$mode" != "--force" ] && [ "$t" -ge "$THRESHOLD_DAYS" ] && [ "$k" -ge "$THRESHOLD_DAYS" ]; then
  echo "nothing to do (threshold $THRESHOLD_DAYS days)"; exit 0
fi
[ "$t" -gt 0 ] || die "talosconfig already expired: follow section B of docs/runbooks/client-cert-renewal.md"

ts=$(date +%Y%m%d-%H%M%S)
umask 077
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cp "$TALOSCONFIG_PATH" "$TALOSCONFIG_PATH.bak-$ts"
cp "$KUBECONFIG_PATH" "$KUBECONFIG_PATH.bak-$ts"
echo "backups: $TALOSCONFIG_PATH.bak-$ts, $KUBECONFIG_PATH.bak-$ts"

# 1. talosconfig: the cluster signs a new os:admin cert; copy endpoints/nodes.
talosctl --talosconfig "$TALOSCONFIG_PATH" config new "$work/talosconfig" --roles os:admin --crt-ttl 8760h
ctx=$(yq '.context' "$work/talosconfig")
# Split the comma lists into words on purpose.
# shellcheck disable=SC2086
ep=$(printf '"%s",' ${ENDPOINTS//,/ })
# shellcheck disable=SC2086
nd=$(printf '"%s",' ${NODES//,/ })
yq -i ".contexts[\"$ctx\"].endpoints = [${ep%,}] | .contexts[\"$ctx\"].nodes = [${nd%,}]" "$work/talosconfig"
talosctl --talosconfig "$work/talosconfig" version --short >/dev/null || die "new talosconfig does not work; old one left in place"
install -m 600 "$work/talosconfig" "$TALOSCONFIG_PATH"
echo "talosconfig renewed: $(talos_days) days left"

# 2. kubeconfig: Talos signs a fresh one-year admin kubeconfig.
talosctl --talosconfig "$TALOSCONFIG_PATH" kubeconfig "$work/kubeconfig" --force --merge=false
n=$(KUBECONFIG=$work/kubeconfig kubectl get nodes --no-headers | wc -l)
[ "$n" -eq "$EXPECTED_NODES" ] || die "new kubeconfig sees $n nodes, expected $EXPECTED_NODES; old one left in place"
install -m 600 "$work/kubeconfig" "$KUBECONFIG_PATH"
echo "kubeconfig renewed: $(kube_days) days left"
echo "done. Update the dates in docs/runbooks/client-cert-renewal.md and docs/projects/expiry-and-drift-tracking.md"
