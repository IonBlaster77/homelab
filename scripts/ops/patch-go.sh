#!/usr/bin/env bash
#
# Rebuild patched Go images from their recipes (supply-chain/*.patch.yaml,
# goRebuild section), on the cluster or on GitHub. Same recipe and steps either
# way (docs/projects/image-patching.md, "Building on GitHub").
#
#   patch-go.sh local  <recipe>...   on the cluster, one at a time; works without
#                                    internet only if every input is cached
#   patch-go.sh github <recipe>...   on GitHub's runners, all at once; builds the
#                                    recipes as pushed on the current branch
#
# Nothing here deploys an image: that is a git change.
set -euo pipefail
where=${1:-} ; shift || true
[ $# -gt 0 ] || { sed -n '3,14s/^# \{0,1\}//p' "$0"; exit 2; }
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"

case $where in
  github)
    branch=$(git branch --show-current)
    git fetch -q origin "$branch"
    git diff --quiet "origin/$branch" -- "$@" || { echo "recipe differs from origin/$branch: push it first" >&2; exit 1; }
    gh workflow run patch-go.yml --ref "$branch" -f "recipes=$*"
    echo "started: gh run list --workflow patch-go.yml" ;;
  local)
    for f in "$@"; do
      while kubectl get workflows -n argo-builds --no-headers | grep -qE ' (Running|Pending) '; do sleep 10; done
      n=$(basename "$f" .patch.yaml)
      w=$(yq -o json "$f" | jq --arg n "$n" '
        (.goRebuild | del(.results)) + {target: (.patched | sub("@.*"; ""))}
        | {apiVersion: "argoproj.io/v1alpha1", kind: "Workflow",
           metadata: {generateName: ("patch-go-" + $n + "-"), namespace: "argo-builds"},
           spec: {workflowTemplateRef: {name: "patch-go"},
                  arguments: {parameters: (to_entries | map({name: .key, value: (.value | tostring)}))}}}' \
        | kubectl create -o name -f -)
      echo "$n: $w"
      until p=$(kubectl get -n argo-builds "$w" -o jsonpath='{.status.phase}') && [[ $p =~ ^(Succeeded|Failed|Error)$ ]]; do sleep 10; done
      kubectl logs -n argo-builds -l "workflows.argoproj.io/workflow=${w#*/}" -c main --tail=-1
      echo "$n: $p"
      [ "$p" = Succeeded ]
    done ;;
  *) echo "first argument: local or github" >&2; exit 2 ;;
esac
