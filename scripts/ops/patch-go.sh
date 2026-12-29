#!/usr/bin/env bash
#
# Rebuild patched images from their recipes (supply-chain/*.patch.yaml), on the
# cluster or on GitHub. Same recipe and steps either
# way (docs/projects/image-patching.md, "Building on GitHub").
#
#   patch-go.sh local  <recipe>...   on the cluster, one at a time; works without
#                                    internet only if every input is cached
#   patch-go.sh github <recipe>...   on GitHub's runners, all at once; builds the
#                                    recipes as pushed on the current branch
#   patch-go.sh import <run id>[:name,name]...
#                                    bring a GitHub run's images (all, or only those
#                                    recipes' that have finished) into Harbor, which
#                                    copies them to GHCR (private, same digest);
#                                    GitHub keeps them for 3 days
#                                    DRY_RUN=1: download and check only
#                                    (also takes an atlas.yml run: our own Atlas image)
#
# Nothing here deploys an image: that is a git change.
set -euo pipefail
where=${1:-} ; shift || true
[ $# -gt 0 ] || { sed -n '3,21s/^# \{0,1\}//p' "$0"; exit 2; }
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"

# A pod with crane and the build pods' Harbor login (registry-push), so the
# password never leaves the cluster.
import_pod() {
  kubectl apply -f - >/dev/null <<Y
apiVersion: v1
kind: Pod
metadata: {name: $1, namespace: argo-builds, labels: {homelab/job: patch-go}}
spec:
  restartPolicy: Never
  activeDeadlineSeconds: 3600
  automountServiceAccountToken: false
  affinity: {nodeAffinity: {requiredDuringSchedulingIgnoredDuringExecution: {nodeSelectorTerms: [{matchExpressions: [{key: node-role.kubernetes.io/control-plane, operator: DoesNotExist}]}]}}}
  securityContext: {runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: {type: RuntimeDefault}}
  containers:
    - name: main
      image: ghcr.io/ionblaster77/patched/crane:v0.22.1-debug-patched.20261227@sha256:bb831825370d2aafd2214f621af5bdf1f65107586da950d7132fa78238dd22ab
      command: [sleep, "3600"]
      env: [{name: DOCKER_CONFIG, value: /docker}]
      securityContext: {allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: {drop: [ALL]}}
      resources: {requests: {cpu: 50m, memory: 128Mi}, limits: {memory: 512Mi}}
      volumeMounts: [{name: work, mountPath: /work}, {name: docker, mountPath: /docker, readOnly: true}]
  volumes:
    - {name: work, emptyDir: {sizeLimit: 2Gi}}
    - {name: docker, secret: {secretName: registry-push, items: [{key: .dockerconfigjson, path: config.json}]}}
Y
  kubectl wait -n argo-builds --for=condition=Ready "pod/$1" --timeout=120s >/dev/null
}

case $where in github|local) scripts/ci/patch-recipe-names.sh "$@" ;; esac

case $where in
  github)
    branch=$(git branch --show-current)
    git fetch -q origin "$branch"
    git diff --quiet "origin/$branch" -- "$@" || { echo "recipe differs from origin/$branch: push it first" >&2; exit 1; }
    gh workflow run patch-go.yml --ref "$branch" -f "recipes=$*"
    echo "started: gh run list --workflow patch-go.yml" ;;
  local)
    branch=$(git branch --show-current)
    # run <template> <name> <parameters as JSON>: one Workflow, wait for it, show its log
    run() {
      local w p
      while kubectl get workflows -n argo-builds --no-headers | grep -qE ' (Running|Pending) '; do sleep 10; done
      w=$(jq -n --arg t "$1" --arg n "$2" --argjson p "$3" '
        {apiVersion: "argoproj.io/v1alpha1", kind: "Workflow",
         metadata: {generateName: ($t + "-" + $n + "-"), namespace: "argo-builds"},
         spec: {workflowTemplateRef: {name: $t},
                arguments: {parameters: ($p | to_entries | map({name: .key, value: (.value | tostring)}))}}}' \
        | kubectl create -o name -f -)
      echo "$2: $w"
      until p=$(kubectl get -n argo-builds "$w" -o jsonpath='{.status.phase}') && [[ $p =~ ^(Succeeded|Failed|Error)$ ]]; do sleep 10; done
      kubectl logs -n argo-builds -l "workflows.argoproj.io/workflow=${w#*/}" -c main --tail=-1
      echo "$2: $p"
      [ "$p" = Succeeded ]
    }
    for f in "$@"; do
      n=$(basename "$f" .patch.yaml) r=$(yq -o json "$f") prev=
      patched=$(jq -r '.patched | sub("@.*"; "")' <<<"$r")
      mapfile -t stages < <(scripts/ci/patch-recipe-stages.sh "$f")
      [ ${#stages[@]} -gt 0 ] || { echo "no build steps in $f" >&2; exit 1; }
      for i in "${!stages[@]}"; do
        s=${stages[i]} target=$patched last=true
        [ $((i + 1)) -eq ${#stages[@]} ] || { target=$patched-step$((i + 1)); last=false; }
        base=$(jq --arg t "$target" --arg w "$last" --arg s "$s" --arg p "$prev" '{target: $t, warmCache: $w}
          + if $s == "osPatch" then {source: (.goRebuild.upstream // .source)} + (.osPatch | del(.method))
            elif ($s | startswith("goRebuild")) then (.[$s] | del(.results)) + (if $p == "" then {} else {base: $p} end)
            else {} end' <<<"$r")
        case $s in
          osPatch) if [ "$(jq -r '.osPatch.method // "copa"' <<<"$r")" = photon ]; then run patch-photon "$n" "$(jq '. + {push: true}' <<<"$base")"; else run patch-image "$n" "$base"; fi ;;
          goRebuild*) run patch-go "$n" "$base" ;;
          build | finish) # reads the folder from GitHub, as pushed on this branch
            run build-image "$n" "$(jq -n --arg t "$target" --arg w "$last" --arg b "$branch" --arg c "$(dirname "$f")/$(jq -r --arg s "$s" '.[$s].context' <<<"$r")" \
              --arg p "${prev:-$(jq -r '.goRebuild.upstream // .source' <<<"$r")}" \
              '{image: ($t | sub(":[^:/]*$"; "")), tag: ($t | sub(".*:"; "")), warmCache: $w, revision: $b, context: $c, buildArg: ("build-arg:BASE=" + $p)}')" ;;
        esac
        prev=$target@$(crane digest "$target")
      done
      echo "in Harbor: $prev"
    done ;;
  import)
    H=registry.jupitertech.net/homelab
    # On disk, not /tmp: the images are several GB, and /tmp is often in memory.
    export TMPDIR=${XDG_CACHE_HOME:-$HOME/.cache}/patch-go; mkdir -p "$TMPDIR"
    tmp=$(mktemp -d) pod=patch-go-import-$$
    trap 'rm -rf "$tmp"; [ -n "${DRY_RUN:-}" ] || kubectl delete pod -n argo-builds "$pod" --ignore-not-found --wait=false >/dev/null' EXIT
    [ -n "${DRY_RUN:-}" ] || import_pod "$pod"
    for arg in "$@"; do
      run=${arg%%:*} want=
      [ "$run" = "$arg" ] || want=${arg#*:}
      # Four at a time: GitHub sends about 1 MB/s per connection.
      gh api "repos/{owner}/{repo}/actions/runs/$run/artifacts?per_page=100" -q '.artifacts[] | select(.expired | not) | .name | select(startswith("image-"))' \
        | { if [ -n "$want" ]; then grep -xE "image-(${want//,/|})"; else cat; fi; } \
        | xargs -P 4 -I{} gh run download "$run" --name {} --dir "$tmp/$run/{}"
      for t in "$tmp/$run"/*/image.tar; do
        d=$(dirname "$t")
        tar -xf "$t" -C "$d"
        name=$(cat "$d/name") digest=$(cat "$d/digest")
        [[ $name =~ ^(patched/[a-z0-9.-]+:[A-Za-z0-9._-]+-patched\.[0-9]{8}[a-z]?|atlas:[0-9a-f]{12})$ && $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "unexpected name or digest in $t" >&2; exit 1; }
        got=$(jq -r '.manifests[0].digest' "$d/image/index.json")
        sum=$(sha256sum "$d/image/blobs/sha256/${digest#sha256:}" | cut -d' ' -f1)
        [[ $got == "$digest" && sha256:$sum == "$digest" ]] || { echo "$name: files don't match $digest" >&2; exit 1; }
        echo "$name@$digest: files match"
        [ -z "${DRY_RUN:-}" ] || continue
        if have=$(crane digest "$H/$name" 2>/dev/null) && [ "$have" != "$digest" ]; then echo "$H/$name already exists as $have" >&2; exit 1; fi
        tar -C "$d" -cf - image | kubectl exec -i -n argo-builds "$pod" -- tar -xf - -C /work
        # shellcheck disable=SC2016
        kubectl exec -n argo-builds "$pod" -- sh -c 'crane push /work/image "$1" && rm -rf /work/image' sh "$H/$name" >/dev/null
        [ "$(crane digest "$H/$name")" = "$digest" ] || { echo "$H/$name: wrong digest after the push" >&2; exit 1; }
        echo "in Harbor: $H/$name@$digest"
      done
    done ;;
  *) echo "first argument: local, github or import" >&2; exit 2 ;;
esac
