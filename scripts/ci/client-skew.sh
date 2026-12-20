#!/usr/bin/env bash
#
# Client/server version skew. Some tools we pin are clients of something the
# cluster runs, and only work within a version range of it. This fails when a
# pin anywhere in the repo is outside that range, on every PR (Renovate's or
# ours) and on main. It checks every pin each time, not only the changed
# lines, so it also flags pins left behind when the cluster is upgraded.
#
# Why: Renovate makes a new client minor a draft needs-planning PR, but only
# for the names its rules list. alpine/k8s 1.38.0 (#1095, kubectl inside)
# arrived as a normal PR while the cluster ran Kubernetes 1.36.8, and nothing
# flagged it. Unlike repo-lint this check is not advisory: the workflow's
# ENFORCE switch does not apply to it.
#
# Server versions come from talos/controlplane.yaml (plaintext lines in the
# SOPS file, changed when the cluster is upgraded):
#   kubernetes  the kubelet image
#   talos       the installer image
#
# Rules (the TABLE below):
#   kubectl     within 1 minor of Kubernetes, either side (upstream
#               version-skew policy)
#   talosctl    the same minor as Talos (this repo's rule, see renovate.json:
#               in-cluster talosctl moves with the Talos upgrade)
#
# To cover another tool, add a TABLE line: tool, server, allowed minor skew,
# and a pattern where @ stands for the version (major.minor). Not covered: an
# image split into repository/tag values, and images inside third-party
# charts (none of either pin these tools today).
#
# Usage: client-skew.sh [repo-root]   (default: the current directory)
# Needs: bash, git, sed.

set -uo pipefail
cd "${1:-.}" || exit 2

# tool      server      skew  pattern (ERE, @ = the client's major.minor)
TABLE='
kubectl     kubernetes  1     registry\.k8s\.io/kubectl:v?@
kubectl     kubernetes  1     rancher/kubectl:v?@
kubectl     kubernetes  1     alpine/k8s:v?@
kubectl     kubernetes  1     bitnami/kubectl:v?@
talosctl    talos       0     ghcr\.io/siderolabs/talosctl:v?@
talosctl    talos       0     siderolabs/talos/releases/download/v@[0-9.]*/talosctl
'

server_version() {
  local f=talos/controlplane.yaml
  case $1 in
    kubernetes) sed -n 's|^[[:space:]]*image:[[:space:]]*ghcr\.io/siderolabs/kubelet:v\([0-9.]*\).*|\1|p' "$f" | head -1 ;;
    talos)      sed -n 's|^[[:space:]]*image:[[:space:]]*[^[:space:]]*installer[^[:space:]]*:v\([0-9.]*\).*|\1|p' "$f" | head -1 ;;
  esac
}
label() {
  case $1 in kubernetes) echo Kubernetes ;; talos) echo Talos ;; *) echo "$1" ;; esac
}
reason() {
  case $1 in
    kubectl)  echo "kubectl supports one minor either side of the API server" ;;
    talosctl) echo "in-cluster talosctl stays on the cluster's Talos minor (renovate.json); bump it with the Talos upgrade" ;;
  esac
}

declare -A SERVER
for s in kubernetes talos; do
  v=$(server_version "$s")
  if [ -z "$v" ]; then
    echo "::error title=client-skew::no $s version found in talos/controlplane.yaml"
    exit 1
  fi
  SERVER[$s]=$v
  echo "$s: $v (talos/controlplane.yaml)"
done

if [ -n "${KUBE_VERSION:-}" ]; then
  k=${SERVER[kubernetes]}
  [ "${KUBE_VERSION%.*}" = "${k%.*}" ] ||
    echo "::warning title=client-skew::KUBE_VERSION is $KUBE_VERSION but talos/controlplane.yaml runs Kubernetes $k. Update KUBE_VERSION in manifest-checks.yml and the defaults in render-apps.sh and validate-rendered.sh."
fi

bad=0
checked=0
while read -r tool server skew pat; do
  [ -z "$tool" ] && continue
  sv=${SERVER[$server]}
  smaj=${sv%%.*}
  smin=${sv#*.}; smin=${smin%%.*}
  re=${pat//@/([0-9]+)\\.([0-9]+)[0-9.]*}
  gre=${pat//@/[0-9]+\\.[0-9]+}
  while IFS= read -r hit; do
    file=${hit%%:*}
    rest=${hit#*:}
    line=${rest%%:*}
    text=${rest#*:}
    case $(sed 's/^[[:space:]]*//' <<< "$text") in \#*) continue ;; esac
    [[ $text =~ $re ]] || continue
    maj=${BASH_REMATCH[1]}
    min=${BASH_REMATCH[2]}
    ref=${BASH_REMATCH[0]}
    checked=$((checked + 1))
    d=$((min - smin))
    [ "$d" -lt 0 ] && d=$((-d))
    if [ "$maj" != "$smaj" ] || [ "$d" -gt "$skew" ]; then
      lo=$((smin - skew)); hi=$((smin + skew))
      if [ "$skew" -eq 0 ]; then want="$smaj.$smin.x"; else want="$smaj.$lo-$smaj.$hi"; fi
      echo "::error file=$file,line=$line,title=$tool version skew::$ref is $tool $maj.$min but the cluster runs $(label "$server") $sv: $(reason "$tool"). Allowed: $want."
      bad=$((bad + 1))
    else
      echo "ok   $tool $maj.$min  $file:$line"
    fi
  done < <(git grep -nE "$gre" -- . ':!*.md' ':!*.sops.yaml' ':!talos/')
done <<< "$TABLE"

echo "client pins checked: $checked, outside the allowed skew: $bad"
[ "$bad" -eq 0 ]
