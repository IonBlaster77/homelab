#!/usr/bin/env bash
#
# Give one CNPG cluster new replication-login certificates with P-384 keys
# (docs/projects/central-ca.md, step 4). Clusters made before CNPG 1.31 keep
# their P-256 keys until the operator's Secrets are deleted; CNPG documents
# this in "Default certificate keys changed to ECDSA P-384".
#
# Usage: cnpg-reissue-logins.sh <namespace>/<cluster>           checks only
#        cnpg-reissue-logins.sh <namespace>/<cluster> --apply   changes it
#
# --apply deletes <cluster>-ca and <cluster>-replication, waits for the
# operator to make new ones, waits until every instance has loaded them, then
# drops the standby's connection once to prove it can log in again. Apps log in
# with passwords and keep their connections. No restarts.
#
# Refuses if anything else depends on that CA: the server certificate must
# already come from the internal CA (step 3).
#
# There is no going back to the old keys, and no need to: if the operator
# doesn't make new Secrets, the instances keep running on the old files.
#
# A hibernated cluster gets new Secrets; the login is first used on resume.
set -uo pipefail

[[ "${1:-}" == */* && ( $# -eq 1 || ( $# -eq 2 && "$2" == --apply ) ) ]] || { sed -n '3,12p' "$0"; exit 2; }
NS=${1%/*} C=${1#*/} APPLY=${2:-}
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
CERTS=/controller/certificates
bad=0
ok()   { echo "  ok    $*"; }
no()   { echo "  STOP  $*"; bad=1; }
die()  { echo "FAILED: $*" >&2; exit 1; }
k()    { kubectl -n "$NS" "$@"; }
q()    { k exec "$1" -c postgres -- psql -XAtqc "$2"; }
# Public certificates only; private keys are never read.
cert() { k get secret "$1" -o json 2>/dev/null | jq -r --arg f "$2" '.data[$f] // empty' | base64 -d; }
bits() { openssl x509 -noout -text 2>/dev/null | sed -n 's/.*Public-Key: (\([0-9]*\) bit).*/\1/p'; }
fp()   { openssl x509 -noout -fingerprint -sha256 2>/dev/null; }
# Log in as the standby does, from the standby, with the files it has loaded.
login() {
  k exec "$standby" -c postgres -- psql -XAtq \
    "host=$C-rw user=streaming_replica dbname=postgres sslmode=verify-ca sslrootcert=$CERTS/server-ca.crt sslcert=$CERTS/streaming_replica.crt sslkey=$CERTS/streaming_replica.key connect_timeout=5" \
    -c "select client_dn from pg_stat_ssl where pid = pg_backend_pid()" 2>&1
}
sender() { q "$primary" "select pid from pg_stat_replication where application_name = '$standby' and state = 'streaming'"; }

echo "== $NS/$C"
j=$(k get clusters.postgresql.cnpg.io "$C" -o json) || die "cannot read the cluster"
g() { jq -r "$1" <<<"$j"; }
paused=$(g '.metadata.annotations["cnpg.io/hibernation"] // "off"')
primary=$(g .status.currentPrimary)

cert "$C-ca" ca.crt > "$W/ca.old"; cert "$C-replication" tls.crt > "$W/rep.old"
[ -s "$W/ca.old" ] && [ -s "$W/rep.old" ] || die "$C-ca or $C-replication is missing"
echo "  now   CA $(bits < "$W/ca.old") bit, login $(bits < "$W/rep.old") bit"
if [ "$(bits < "$W/ca.old")" = 384 ] && [ "$(bits < "$W/rep.old")" = 384 ]; then echo "Nothing to do: already P-384."; exit 0; fi

[ "$(g '.spec.certificates | (.clientCASecret // "") + (.replicationTLSSecret // "")')" = "" ] \
  && ok "the operator manages the login certificates" || no "clientCASecret or replicationTLSSecret is set by hand"
[ "$(g '.status.certificates.serverCASecret')" != "$C-ca" ] && [ "$(g '.status.certificates.serverTLSSecret')" != "$C-server" ] \
  && ok "the server certificate doesn't use this CA" || no "the server certificate still uses $C-ca (do step 3 first)"
[ "$(k get secret "$C-ca" "$C-replication" -o json | jq --arg c "$C" '[.items[] | select(any(.metadata.ownerReferences[]?; .kind == "Cluster" and .name == $c))] | length')" = 2 ] \
  && ok "both Secrets belong to the cluster" || no "a Secret isn't owned by the cluster"
n=$(k get poolers.postgresql.cnpg.io -o json | jq --arg c "$C" '[.items[] | select(.spec.cluster.name == $c)] | length')
[ "$n" = 0 ] && ok "no Pooler" || no "a Pooler has a certificate from this CA"

# Every other copy of this CA, or certificate signed by it, in the lab.
mine=$(fp < "$W/ca.old")
kubectl get secret,configmap -A -o json | jq -r --arg ns "$NS" --arg c "$C" '
  .items[] | . as $o | .data // {} | to_entries[] | select(.key | test("\\.(crt|pem)$"))
  | select(($o.metadata.namespace == $ns and $o.kind == "Secret" and ($o.metadata.name | IN($c + "-ca", $c + "-replication", $c + "-server"))) | not)
  | [$o.kind + "/" + $o.metadata.namespace + "/" + $o.metadata.name + ":" + .key, (if $o.kind == "Secret" then .value else (.value | @base64) end)] | @tsv' > "$W/all.tsv"
[ -s "$W/all.tsv" ] || die "cannot list the certificates in the cluster"
found=
while IFS=$'\t' read -r where data; do
  base64 -d <<<"$data" > "$W/one" 2>/dev/null
  grep -q 'BEGIN CERTIFICATE' "$W/one" || continue
  if [ "$(fp < "$W/one")" = "$mine" ] || openssl verify -partial_chain -CAfile "$W/ca.old" "$W/one" >/dev/null 2>&1; then found+=" $where"; fi
done < "$W/all.tsv"
[ -z "$found" ] && ok "nothing else uses this CA" || no "also used by:$found"

op=$(kubectl get deploy -A -l app.kubernetes.io/name=cloudnative-pg -o json | jq '[.items[].status.readyReplicas // 0] | add // 0')
[ "$op" -ge 1 ] && ok "the operator is running" || no "no running CloudNativePG operator"

if [ "$paused" = on ]; then
  ok "hibernated: no instances to check"
else
  want=$(g .spec.instances)
  [ "$(g .status.phase)" = "Cluster in healthy state" ] && [ "$(g '.status.readyInstances // 0')" = "$want" ] \
    && ok "healthy, $want of $want ready" || no "not healthy: $(g .status.phase), $(g '.status.readyInstances // 0') of $want ready"
  [ "$want" = 2 ] || no "written for 2 instances, this has $want"
  standby=$(g ".status.instanceNames[] | select(. != \"$primary\")" | head -1)
  before=$(sender)
  [ -n "$before" ] && ok "standby $standby is streaming" || no "standby $standby is not streaming"
  r=$(login); [ "$r" = /CN=streaming_replica ] && ok "the login test works with today's certificate" || no "the login test fails already: $r"
fi

[ "$bad" = 0 ] || { echo "Not safe to change."; exit 1; }
if [ "$APPLY" != --apply ]; then echo "Ready. Nothing was changed; add --apply to do it."; exit 0; fi

restarts() { k get pods -l "cnpg.io/cluster=$C,cnpg.io/podRole=instance" -o json | jq -c '[.items[] | [.metadata.name, .metadata.uid, ([.status.containerStatuses[], .status.initContainerStatuses[]? | .restartCount] | add)]]'; }
r0=$(restarts)
k delete secret "$C-ca" "$C-replication" || die "delete failed"

for _ in $(seq 30); do
  sleep 2
  cert "$C-ca" ca.crt > "$W/ca.new"; cert "$C-replication" tls.crt > "$W/rep.new"
  [ -s "$W/ca.new" ] && [ -s "$W/rep.new" ] && openssl verify -CAfile "$W/ca.new" "$W/rep.new" >/dev/null 2>&1 && break
done
openssl verify -CAfile "$W/ca.new" "$W/rep.new" >/dev/null 2>&1 || die "no valid new Secrets after a minute; the instances still run on the old files, check the operator's log"
[ "$(fp < "$W/ca.new")" != "$mine" ] || die "the CA is unchanged"
[ "$(bits < "$W/ca.new")" = 384 ] && [ "$(bits < "$W/rep.new")" = 384 ] || die "the new keys are not P-384"
ok "new CA and login certificate, both P-384"
if [ "$paused" = on ]; then echo "Done. The new login is first used when the cluster resumes."; exit 0; fi

for p in "$primary" "$standby"; do
  loaded=
  for _ in $(seq 30); do
    a=$(k exec "$p" -c postgres -- cat "$CERTS/client-ca.crt" | fp); b=$(k exec "$p" -c postgres -- cat "$CERTS/streaming_replica.crt" | fp)
    [ "$a" = "$(fp < "$W/ca.new")" ] && [ "$b" = "$(fp < "$W/rep.new")" ] && { loaded=1; break; }
    sleep 2
  done
  [ -n "$loaded" ] && ok "$p has the new files" || die "$p has not loaded the new files after a minute"
done

for _ in $(seq 10); do r=$(login); [ "$r" = /CN=streaming_replica ] && break; sleep 2; done
[ "$r" = /CN=streaming_replica ] && ok "the new certificate logs in" || die "the new certificate can't log in: $r"

old=$(sender)
[ -z "$old" ] || q "$primary" "select pg_terminate_backend($old)" >/dev/null
new=
for _ in $(seq 20); do sleep 2; new=$(sender); [ -n "$new" ] && [ "$new" != "$old" ] && break; done
[ -n "$new" ] && [ "$new" != "$old" ] && ok "the standby reconnected and is streaming" || die "the standby has not reconnected"

archived() { q "$primary" "select archived_count from pg_stat_archiver"; }
a0=$(archived)
q "$primary" "select pg_logical_emit_message(true, 'reissue-check', 'x')" >/dev/null; q "$primary" "select pg_switch_wal()" >/dev/null
for _ in $(seq 15); do sleep 2; [ "$(archived)" -gt "$a0" ] && break; done
[ "$(archived)" -gt "$a0" ] && ok "WAL archiving works" || die "no WAL file archived within 30 seconds"
[ "$(restarts)" = "$r0" ] && ok "no restarts" || die "an instance restarted"
j=$(k get clusters.postgresql.cnpg.io "$C" -o json)
[ "$(g .status.phase)" = "Cluster in healthy state" ] || die "the cluster reports: $(g .status.phase)"
echo "Done."
