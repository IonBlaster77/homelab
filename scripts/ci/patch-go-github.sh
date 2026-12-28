#!/usr/bin/env bash
#
# Run a patch-go rebuild on a GitHub runner (.github/workflows/patch-go.yml).
#
# The build and verify steps are NOT copied here: they are read from the Argo
# WorkflowTemplate the cluster uses (workflowtemplate-patch-go.yaml: script,
# BuildKit/Trivy image and env), so both places build the same way and one
# recipe gives the same image digest in both.
#
# Recipes with an `osPatch` section (system packages updated first, the cluster's
# patch-image) get that step here too, read from workflowtemplate-patch-image.yaml;
# its result replaces goRebuild.base, which only the cluster can reach.
#
# Recipes don't have to be Go: `osPatch` alone updates the system packages, and a
# `build.context` folder (its Dockerfile) is built on top, or from upstream when
# there is no `osPatch`. Its `ARG BASE` gets the image from the step before.
# Those recipes name the upstream image, pinned by digest, in `source`.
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
os_tpl=$wf/workflowtemplate-patch-image.yaml
os_base="" os_suffix=-os
mkdir -p "$out"; out=$(cd "$out" && pwd)

public() { sed -e 's#^registry\.jupitertech\.net/dockerhub/#docker.io/#' \
  -e 's#^registry\.jupitertech\.net/ghcr/#ghcr.io/#' \
  -e 's#^registry\.jupitertech\.net/quay/#quay.io/#' \
  -e 's#^registry\.jupitertech\.net/mcr/#mcr.microsoft.com/#' \
  -e 's#^registry\.jupitertech\.net/k8s/#registry.k8s.io/#' \
  -e 's#^registry\.jupitertech\.net/gcr/#gcr.io/#' \
  -e 's#^registry\.jupitertech\.net/homelab/#ghcr.io/ionblaster77/#'; }

# Recipe value, else the template's default. The target is `patched` without a digest.
param() {
  local v
  case $1 in
    target) v=$(yq -r '.patched' "$recipe"); v=${v%@*}; echo "localhost:5000/${v#registry.jupitertech.net/homelab/}"; return ;;
    push) echo true; return ;;
    base) if [ -n "$os_base" ]; then echo "$os_base"; return; fi ;;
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

# tool_image <image>: the build tools the cluster runs (BuildKit, Trivy) are our
# own patched copies, private on GHCR. A runner can't pull those, so it uses the
# upstream image each one was made from: same version, pinned in its recipe.
tool_image() {
  local n f
  case $1 in
    ghcr.io/ionblaster77/patched/*)
      n=${1#ghcr.io/ionblaster77/patched/}; n=${n%%:*}
      f=$(find "$repo/kubernetes" -path "*/supply-chain/$n.patch.yaml")
      [ -f "$f" ] || { echo "no recipe for $1" >&2; exit 1; }
      yq -r '.goRebuild.upstream // .source' "$f" | public ;;
    *) echo "$1" ;;
  esac
}

# step <template name> <docker args...>: run that template's container script
step() {
  local t=$1 img script name ref args=()
  shift
  export t
  img=$(yq -r '.spec.templates[] | select(.name == strenv(t)) | .container.image' "$tpl")
  img=$(tool_image "$img")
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

# os_param <name>: patch-image parameter: recipe's osPatch, else the template's default
os_param() {
  local v
  case $1 in
    source) v=$(yq -r '.goRebuild.upstream // .source // ""' "$recipe" | public) ;;
    target) v=$(param target)$os_suffix ;;
    *) v=$(k=$1 yq -r '.osPatch[strenv(k)] // ""' "$recipe")
       [ -n "$v" ] || v=$(k=$1 yq -r 'select(.kind == "WorkflowTemplate") | .spec.arguments.parameters[] | select(.name == strenv(k)) | .value' "$os_tpl") ;;
  esac
  # These are pasted into the script (as Argo does), so allow plain values only.
  [[ $v =~ ^[A-Za-z0-9._:/@,-]*$ ]] || { echo "osPatch.$1: unexpected characters" >&2; exit 1; }
  printf '%s' "$v"
}

# pushed_digest <localhost:5000/name:tag>
pushed_digest() {
  local d
  d=$(curl -fsSI -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.index.v1+json' \
    "http://localhost:5000/v2/$(sed -E 's#^localhost:5000/(.*):([^:]+)$#\1/manifests/\2#' <<<"$1")" | tr -d '\r' | awk 'tolower($1) == "docker-content-digest:" {print $2}')
  [[ $d =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "no digest for $1" >&2; exit 1; }
  echo "$d"
}

# os_step <yq path of the container> <docker args...>
os_step() {
  local c=$1 img script name value args=() p
  shift
  img=$(yq -r "select(.kind == \"WorkflowTemplate\") | $c | .image" "$os_tpl")
  img=$(tool_image "$img")
  script=$(yq -r "select(.kind == \"WorkflowTemplate\") | $c | .args[0]" "$os_tpl")
  while [[ $script =~ \{\{workflow\.parameters\.([A-Za-z]+)\}\} ]]; do
    p=${BASH_REMATCH[1]}; value=$(os_param "$p")
    script=${script//"{{workflow.parameters.$p}}"/$value}
  done
  while IFS=$'\t' read -r name value; do [ -z "$name" ] || args+=(-e "$name=$value"); done \
    < <(yq -r "select(.kind == \"WorkflowTemplate\") | $c | .env // [] | .[] | [.name, .value] | @tsv" "$os_tpl")
  docker run --rm --network host --user 1000:1000 -v "$work:/work" -v "$tools:/tools" "${args[@]}" "$@" \
    --entrypoint sh "$img" -euc "$script"
}

tpls=$(mktemp -d); chmod 0755 "$tpls"
for k in findings.tpl packages.tpl; do
  k=$k yq -r 'select(.kind == "ConfigMap" and .metadata.name == "patch-image-templates") | .data[strenv(k)]' "$os_tpl" > "$tpls/$k"
  [ -s "$tpls/$k" ] || { echo "no $k in $os_tpl" >&2; exit 1; }
done
sandbox=(--security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined)

echo "recipe: ${recipe#"$repo"/}"
echo "target: $(param target)"

has() { [ "$(k=$1 yq '.[strenv(k)] | tag' "$recipe")" = '!!map' ]; }
has goRebuild || has build || os_suffix=
if has osPatch; then
  work=$(mktemp -d) tools=$(mktemp -d); chmod 0777 "$work" "$tools"
  t='.spec.templates[] | select(.name == "patch")'
  os_step "$t | .initContainers[] | select(.name == \"fetch-copa\")"
  os_step "$t | .initContainers[] | select(.name == \"report\")"
  os_step "$t | .container" "${sandbox[@]}" 2>&1 | tee "$out/os-patch.log"
  os_step '.spec.templates[] | select(.name == "verify") | .container' -v "$tpls:/tpl:ro" 2>&1 | tee "$out/os-verify.log"
  t=$(os_param target)
  os_base=$t@$(pushed_digest "$t")
  echo "base with updated packages: $os_base"
fi

if has build; then
  ctx=$(mktemp -d); src=$(dirname "$recipe")/$(yq -r '.build.context' "$recipe")
  [ -f "$src/Dockerfile" ] || { echo "no Dockerfile in $src" >&2; exit 1; }
  cp -r "$src/." "$ctx"
  # The same images, from where a runner can reach them
  sed -i -E -e 's#registry\.jupitertech\.net/dockerhub/#docker.io/#g' -e 's#registry\.jupitertech\.net/(ghcr|quay)/#\1.io/#g' \
    -e 's#registry\.jupitertech\.net/gcr/#gcr.io/#g' -e 's#registry\.jupitertech\.net/mcr/#mcr.microsoft.com/#g' -e 's#registry\.jupitertech\.net/k8s/#registry.k8s.io/#g' "$ctx/Dockerfile"
  t=$(param target)
  docker build --network host --provenance=false --sbom=false --progress plain --platform linux/amd64 \
    --build-arg "BASE=${os_base:-$(os_param source)}" -t "$t" "$ctx" 2>&1 | tee "$out/build.log"
  docker push -q "$t"
  work=$(mktemp -d) tools=$(mktemp -d) os_suffix=; chmod 0777 "$work" "$tools"
  os_step '.spec.templates[] | select(.name == "verify") | .container' -v "$tpls:/tpl:ro" 2>&1 | tee "$out/verify.log"
fi

if ! has goRebuild; then
  t=$(param target)
  echo "${t#localhost:5000/}" > "$out/name"
  pushed_digest "$t" > "$out/digest"
  echo "image: $t@$(cat "$out/digest")"
  exit 0
fi

work=$(mktemp -d); chmod 0777 "$work"
step build "${sandbox[@]}" 2>&1 | tee "$out/build.log"
step verify -v "$tpls:/tpl:ro" 2>&1 | tee "$out/verify.log"

t=$(param target)
digest=$(grep -oE 'image \(pushed\): .*@sha256:[0-9a-f]{64}' "$out/build.log" | grep -oE 'sha256:[0-9a-f]{64}')
echo "${t#localhost:5000/}" > "$out/name"
echo "$digest" > "$out/digest"
