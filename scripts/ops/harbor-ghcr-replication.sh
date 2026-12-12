#!/usr/bin/env bash
#
# Copy Harbor's OWN patched images from Harbor to GHCR, so Harbor can still
# start when it can't pull from itself (docs/projects/image-patching.md,
# "Rules"). Only those: every other patched app may depend on Harbor and
# stays Harbor-only (keeps GHCR storage small; decided 2026-12-12).
#
#   Harbor  registry.jupitertech.net/homelab/patched/harbor-<component>:<tag>
#   GHCR    ghcr.io/ionblaster77/patched/harbor-<component>:<tag>  (same digest)
#
# Naming rule: a patched Harbor component image is named "harbor-" plus the
# upstream name without a duplicate prefix: goharbor/harbor-core ->
# harbor-core, goharbor/nginx-photon -> harbor-nginx-photon,
# goharbor/registry-photon -> harbor-registry-photon. Anything else that must
# start without Harbor (e.g. patched Longhorn core images) needs its own
# filter added below first.
#
# Sets up, through the Harbor API (Harbor keeps all of it in its database):
#   - registry endpoint "ghcr-push": type github-ghcr, credential from
#     kubernetes/platform/system/harbor/secret-ghcr-push.sops.yaml
#   - the existing proxy-cache endpoint "ghcr": logs in with the read-only
#     token (secret-ghcr-pull.sops.yaml), so private images come through
#   - replication policy "patched-to-ghcr": local homelab/patched/harbor-*
#     (images only) -> ghcr-push, namespace ionblaster77 replacing "homelab";
#     on every push; never replicates deletions, never overwrites a tag.
#
# Usage (from anywhere; reads SOPS from this repo, prints no secrets):
#   harbor-ghcr-replication.sh            create/update, policy DISABLED
#   ENABLE=1 harbor-ghcr-replication.sh   ... and enable the policy
#   RUN=1 harbor-ghcr-replication.sh      ... and copy all matching images now
#   STATUS=1 harbor-ghcr-replication.sh   show endpoint, policy, last runs
#
# Idempotent. Re-run after rotating the token (updates the endpoint).
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
H=registry.jupitertech.net
VIP=10.77.20.60
NS=ionblaster77
EP=ghcr-push
POL=patched-to-ghcr

sec() { sops -d --extract "[\"stringData\"][\"$2\"]" "$repo/kubernetes/platform/system/harbor/$1"; }
PW=$(sec secret-harbor.sops.yaml HARBOR_ADMIN_PASSWORD) || exit 1
api() { # method path [json] -> body, then HTTP code on the last line
  curl -s -m 60 --resolve "$H:443:$VIP" -u "admin:$PW" -X "$1" "https://$H/api/v2.0$2" \
    -H "Content-Type: application/json" ${3:+--data-binary @-} -w '\n%{http_code}' <<<"${3:-}"
}
body() { sed '$d'; }
code() { tail -1; }

rid=$(api GET "/registries?q=name%3D$EP" | body | jq -r --arg n "$EP" '.[]|select(.name==$n)|.id' | head -1)
pid=$(api GET "/replication/policies?name=$POL" | body | jq -r --arg n "$POL" '.[]|select(.name==$n)|.id' | head -1)

if [ "${STATUS:-0}" = 1 ]; then
  [ -n "$rid" ] && api GET "/registries/$rid" | body | jq '{id,name,type,url,status,credential:{type:.credential.type,access_key:.credential.access_key}}'
  [ -n "$pid" ] && api GET "/replication/policies/$pid" | body | jq '{id,name,enabled,trigger,filters,dest_namespace,dest_namespace_replace_count,deletion,override}'
  [ -n "$pid" ] && api GET "/replication/executions?policy_id=$pid&page_size=5" | body | jq -r '.[]|"\(.id) \(.status) \(.trigger) start=\(.start_time) total=\(.total) ok=\(.succeed) failed=\(.failed)"'
  unset PW; exit 0
fi

U=$(sec secret-ghcr-push.sops.yaml username) || exit 1
T=$(sec secret-ghcr-push.sops.yaml password) || exit 1
ep=$(jq -n --arg n "$EP" --arg u "$U" --arg t "$T" \
  '{name:$n,type:"github-ghcr",url:"https://ghcr.io",insecure:false,
    description:"Push target for homelab/patched/harbor-* (scripts/ops/harbor-ghcr-replication.sh)",
    credential:{type:"basic",access_key:$u,access_secret:$t}}')
unset T

# Credentials are checked before anything is saved.
c=$(api POST /registries/ping "$(jq '{type,url,insecure,credential_type:.credential.type,access_key:.credential.access_key,access_secret:.credential.access_secret}' <<<"$ep")" | code)
[ "$c" = 200 ] || { echo "ping ghcr.io with the token: HTTP $c (not saved)"; unset PW ep; exit 1; }
echo "ping ghcr.io with the token: OK"
if [ -z "$rid" ]; then
  c=$(api POST /registries "$ep" | code)
  rid=$(api GET "/registries?q=name%3D$EP" | body | jq -r --arg n "$EP" '.[]|select(.name==$n)|.id' | head -1)
  echo "endpoint $EP created: HTTP $c id=$rid"
else
  c=$(api PUT "/registries/$rid" "$(jq '{name,url,insecure,description,credential_type:.credential.type,access_key:.credential.access_key,access_secret:.credential.access_secret}' <<<"$ep")" | code)
  echo "endpoint $EP updated: HTTP $c id=$rid"
fi
unset ep
[ -n "$rid" ] || { unset PW; exit 1; }

# Harbor's ghcr proxy-cache endpoint (made anonymous by
# restructure-tools/harbor-proxy-setup.sh): log it in with the read-only token,
# so nodes get our private ghcr.io/ionblaster77/* images through the proxy
# too. Public ghcr.io images are unaffected.
prx=$(api GET "/registries?q=name%3Dghcr" | body | jq -r '.[]|select(.name=="ghcr")|.id' | head -1)
if [ -n "$prx" ]; then
  PU=$(sec secret-ghcr-pull.sops.yaml username) || exit 1
  PT=$(sec secret-ghcr-pull.sops.yaml password) || exit 1
  cred=$(jq -n --arg u "$PU" --arg t "$PT" '{credential_type:"basic",access_key:$u,access_secret:$t}')
  unset PT
  c=$(api POST /registries/ping "$(jq '. + {type:"github-ghcr",url:"https://ghcr.io",insecure:false}' <<<"$cred")" | code)
  if [ "$c" = 200 ]; then
    c=$(api PUT "/registries/$prx" "$cred" | code)
    echo "proxy endpoint ghcr (id $prx) logged in with the read token: HTTP $c"
  else
    echo "proxy endpoint ghcr: ping with the read token failed (HTTP $c), left unchanged"
  fi
  unset cred
fi

enabled=false; [ "${ENABLE:-0}" = 1 ] || [ "${RUN:-0}" = 1 ] && enabled=true
pol=$(jq -n --arg n "$POL" --arg ns "$NS" --argjson rid "$rid" --argjson en "$enabled" \
  '{name:$n,
    description:"Copies Harbor'"'"'s own patched images (homelab/patched/harbor-*) to GHCR so Harbor can start without itself. scripts/ops/harbor-ghcr-replication.sh",
    dest_registry:{id:$rid}, dest_namespace:$ns, dest_namespace_replace_count:1,
    filters:[{type:"name",value:"homelab/patched/harbor-*"},{type:"resource",value:"image"}],
    trigger:{type:"event_based"}, deletion:false, override:false,
    enabled:$en, speed:-1, copy_by_chunk:false}')
if [ -z "$pid" ]; then
  c=$(api POST /replication/policies "$pol" | code)
  pid=$(api GET "/replication/policies?name=$POL" | body | jq -r --arg n "$POL" '.[]|select(.name==$n)|.id' | head -1)
  echo "policy $POL created (enabled=$enabled): HTTP $c id=$pid"
else
  c=$(api PUT "/replication/policies/$pid" "$pol" | code)
  echo "policy $POL updated (enabled=$enabled): HTTP $c id=$pid"
fi

if [ "${RUN:-0}" = 1 ] && [ -n "$pid" ]; then
  c=$(api POST /replication/executions "{\"policy_id\":$pid}" | code)
  echo "manual copy of all matching images started: HTTP $c (STATUS=1 shows progress)"
fi
unset PW
