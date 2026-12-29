#!/usr/bin/env bash
# Test a set of patched Harbor images beside the real Harbor, before a PR puts
# them live: start a throwaway Harbor on a worker (its own database, Redis and
# storage, nothing shared), ask it everything the real one does (login, push, pull,
# resumed upload, wrong digest, replication, delete, garbage collection, audit
# purge, metrics), first on the images in values.yaml, then on the ones in the
# recipes, and compare the answers.
#
#   scripts/ops/harbor-image-test/run.sh        run from the branch with the new
#                                               digests in supply-chain/*.patch.yaml
#
# Needs kubectl, crane, jq, yq, python3 and openssl. Takes about 5 minutes. Pulls
# images on a worker: not during the hourly Longhorn backup. 'portal' shows
# as unhealthy in both: the test has none.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../../.." && pwd)
WORK=$(mktemp -d); export WORK; pf=
cleanup() { [ -z "$pf" ] || kill "$pf" 2>/dev/null || true; kubectl delete pod,cm -n argo-builds smoke-harbor --ignore-not-found --now >/dev/null || true; echo "answers: $WORK"; }
trap cleanup EXIT
harbor=kubernetes/platform/system/harbor
ref() { # ref now|new <image name>
  local p; p=$(yq -r .patched "$root/$harbor/supply-chain/$2.patch.yaml"); [[ $p == *@sha256:* ]] || { echo "$2: no digest in its recipe" >&2; return 1; }
  if [ "$1" = new ]; then echo "ghcr.io/ionblaster77/patched/${p##*/patched/}"
  else git -C "$root" show "origin/main:$harbor/supply-chain/$2.patch.yaml" | yq -r .patched | sed 's#.*/patched/#ghcr.io/ionblaster77/patched/#'; fi
}
for w in now new; do
  jq -n --arg core "$(ref $w harbor-core)" --arg js "$(ref $w harbor-jobservice)" --arg ex "$(ref $w harbor-exporter)" \
    --arg rg "$(ref $w harbor-registry-photon)" --arg rc "$(ref $w harbor-registryctl)" \
    --arg redis "redis:8.12.2-alpine@sha256:7c001f908c1ff6b7cb87fabf75dce17abea4de0f4a4a1e26d94a43a7c2a4ddb2" \
    --arg pg "ghcr.io/cloudnative-pg/postgresql:18.7-standard-trixie@sha256:098d55e73d851849dc7eb0cc4d7f2c93c33c57696bcccccedbde746641e21b54" \
    '$ARGS.named' > "$WORK/$w.json"
  echo "== $w"; jq -r '.core, .js, .ex, .rg, .rc' "$WORK/$w.json"
  bash "$here/start.sh" "$WORK/$w.json" >/dev/null
  kubectl wait pod/smoke-harbor -n argo-builds --for=condition=Ready --timeout=240s
  for _ in $(seq 60); do
    kubectl exec -n argo-builds smoke-harbor -c core -- curl -s http://localhost:8080/api/v2.0/health | grep -q '"name":"jobservice","status":"healthy"' && break; sleep 2
  done
  kubectl port-forward -n argo-builds pod/smoke-harbor 8080:8080 15000:5000 18081:8081 18082:8082 18102:8102 18103:8103 18104:8104 >/dev/null 2>&1 & pf=$!
  sleep 3; (cd "$WORK" && python3 "$here/checks.py" > "$w.out" 2>&1) || true; kill "$pf"; pf=
  kubectl get pod -n argo-builds smoke-harbor -o json | jq -r '"restarts: \([.status.containerStatuses[] | "\(.name)=\(.restartCount)"] | join(" "))"'
  for c in core jobservice registry registryctl exporter; do kubectl logs -n argo-builds smoke-harbor -c $c > "$WORK/$w.$c.log"; echo "$c: $(grep -ciE 'panic|fatal' "$WORK/$w.$c.log" || true) panics"; done
  echo "$(wc -l < "$WORK/$w.out") answers"
done
if diff "$WORK/now.out" "$WORK/new.out"; then echo "SAME answers from both sets"; else echo "DIFFERENT answers (- now in use, + new)"; exit 1; fi
