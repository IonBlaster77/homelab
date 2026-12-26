#!/usr/bin/env bash
#
# Run a patch-go rebuild on a GitHub runner (.github/workflows/patch-go.yml).
#
# The build and verify steps are NOT copied here: they are read from the Argo
# WorkflowTemplate the cluster uses (workflowtemplate-patch-go.yaml: script,
# BuildKit/Trivy image and env), so both places build the same way and one
# recipe gives the same image digest in both.
#
# Only the image names differ. A GitHub runner can't reach Harbor, so its proxy
# and homelab names become the registries behind them (same digests), and the
# result goes to a throwaway registry on the runner. A separate job, which runs
# no third-party code, publishes it to GHCR.
#
# Usage: patch-go-github.sh <recipe.patch.yaml> <output dir>
# Needs: docker, yq (mikefarah v4), a registry on localhost:5000.
set -euo pipefail
recipe=$1 out=$2
repo=$(cd "$(dirname "$0")/../.." && pwd)
wf=$repo/kubernetes/platform/system/argo-workflows
tpl=$wf/workflowtemplate-patch-go.yaml
mkdir -p "$out"; out=$(cd "$out" && pwd)

public() { sed -e 's#^registry\.jupitertech\.net/dockerhub/#docker.io/#' \
  -e 's#^registry\.jupitertech\.net/ghcr/#ghcr.io/#' \
  -e 's#^registry\.jupitertech\.net/quay/#quay.io/#' \
  -e 's#^registry\.jupitertech\.net/homelab/#ghcr.io/ionblaster77/#'; }

# Recipe value, else the template's default. The target is `patched` without a digest.
param() {
  local v
  case $1 in
    target) v=$(yq -r '.patched' "$recipe"); v=${v%@*}; echo "localhost:5000/${v#registry.jupitertech.net/homelab/}"; return ;;
    push) echo true; return ;;
  esac
  v=$(k=$1 yq -r '.goRebuild[strenv(k)] // ""' "$recipe")
  if [ -z "$v" ]; then
    case $1 in
      prepare | fixes | test) ;;
      cgo | output | workdir | requireIdentical | sourceDateEpoch)
        v=$(k=$1 yq -r '.spec.arguments.parameters[] | select(.name == strenv(k)) | .value' "$tpl") ;;
      *) echo "recipe has no goRebuild.$1" >&2; exit 1 ;;
    esac
  fi
  case $1 in upstream | base | goImage | goImageAsIs) v=$(public <<<"$v") ;; esac
  printf '%s' "$v"
}

# step <template name> <docker args...>: run that template's container script
step() {
  local t=$1 img script name ref args=()
  shift
  export t
  img=$(yq -r '.spec.templates[] | select(.name == strenv(t)) | .container.image' "$tpl")
  script=$(yq -r '.spec.templates[] | select(.name == strenv(t)) | .container.args[0]' "$tpl")
  while IFS=$'\t' read -r name ref; do
    if [[ $ref =~ ^\{\{workflow\.parameters\.([A-Za-z]+)\}\}$ ]]; then ref=$(param "${BASH_REMATCH[1]}"); fi
    [ "$name" = BUILDKITD_FLAGS ] && ref= # set below: the runner can sandbox properly
    export "S_$name=$ref"
    args+=(-e "$name")
  done < <(yq -r '.spec.templates[] | select(.name == strenv(t)) | .container.env[] | [.name, .value] | @tsv' "$tpl")
  # Values may be multi-line: pass them through docker's own environment, not argv
  ( for name in $(compgen -v S_); do export "${name#S_}=${!name}"; done
    docker run --rm --network host --user 1000:1000 -v "$work:/work" "${args[@]}" "$@" \
      --entrypoint sh "$img" -euc "$script" )
  for name in $(compgen -v S_); do unset "$name"; done
}

work=$(mktemp -d); chmod 0777 "$work"
echo "recipe: ${recipe#"$repo"/}"
echo "target: $(param target)"
step build --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --security-opt systempaths=unconfined 2>&1 | tee "$out/build.log"

tpls=$(mktemp -d); chmod 0755 "$tpls"
f=$(grep -l 'name: patch-image-templates' "$wf"/*.yaml | xargs grep -l 'kind: ConfigMap' | head -1)
for k in findings.tpl packages.tpl; do
  k=$k yq -r 'select(.kind == "ConfigMap" and .metadata.name == "patch-image-templates") | .data[strenv(k)]' "$f" > "$tpls/$k"
done
step verify -v "$tpls:/tpl:ro" 2>&1 | tee "$out/verify.log"

t=$(param target)
digest=$(grep -oE 'image \(pushed\): .*@sha256:[0-9a-f]{64}' "$out/build.log" | grep -oE 'sha256:[0-9a-f]{64}')
echo "${t#localhost:5000/}" > "$out/name"
echo "$digest" > "$out/digest"
