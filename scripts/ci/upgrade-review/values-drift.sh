#!/usr/bin/env bash
#
# Values drift for chart version bumps: compare the chart's default values at
# the old and the new version, and check our overrides against them.
#
# A chart that renames or moves a key still renders and passes kubeconform,
# while our value on the old key is silently ignored. This reports:
#   - overrides on keys the old chart had and the new one doesn't (ignored now)
#   - defaults that changed on keys we don't override
#
# Usage: values-drift.sh <base-ref> <out-dir>   (run from the repo root, PR tree checked out)
#   Writes <out-dir>/<app>.md and <out-dir>/<app>.removed (count of lost overrides).
#
# Bumps handled:
#   - app.yaml: a Helm-repo chart source whose targetRevision changed. Overrides
#     are its $values/ valueFiles plus inline values/valuesObject.
#   - Chart.yaml with dependencies (umbrella charts such as argocd, cilium): a
#     dependency whose version changed. Defaults come from the vendored
#     charts/<name>-<version>.tgz at base and PR (what Argo CD renders), falling
#     back to the chart repo. Overrides are the umbrella's values.yaml plus the
#     Application's valueFiles, under the dependency's alias or name.
#
# Needs: helm, yq (mikefarah v4), jq, git.

set -uo pipefail
BASE=${1:?usage: values-drift.sh <base-ref> <out-dir>}
OUT=${2:?usage: values-drift.sh <base-ref> <out-dir>}
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

show_values() { # repo chart version -> stdout (YAML)
  local repo=$1 chart=$2 ver=$3
  case $repo in
    http://*|https://*) helm show values --repo "$repo" "$chart" --version "$ver" ;;
    oci://*) helm show values "$repo/$chart" --version "$ver" ;;
    *) helm show values "oci://$repo/$chart" --version "$ver" ;;
  esac
}

to_json() { # yaml file(s) -> one JSON object (later files win, like helm -f)
  local f merged='{}'
  for f in "$@"; do
    [ -s "$f" ] || continue
    merged=$(jq -c --argjson a "$merged" '$a * (. // {})' <(yq -o=json -I=0 '.' "$f" 2>/dev/null | head -1)) || return 1
  done
  printf '%s\n' "$merged"
}

drift() { # app label old-defaults.yaml new-defaults.yaml overrides.json
  local app=$1 label=$2
  to_json "$3" > "$WORK/old.json" && to_json "$4" > "$WORK/new.json" || {
    printf '**Values drift** (%s): could not parse the chart defaults.\n\n' "$label" >> "$OUT/$app.md"
    return
  }
  jq -r --arg label "$label" --slurpfile old "$WORK/old.json" --slurpfile new "$WORK/new.json" \
     -f "$HERE/drift.jq" "$5" > "$WORK/drift.out"
  head -1 "$WORK/drift.out" | awk -v f="$OUT/$app.removed" '{ n = $1; if ((getline prev < f) > 0) n += prev; print n > f }'
  tail -n +2 "$WORK/drift.out" >> "$OUT/$app.md"
}

CHANGED=$(git diff --name-only "$BASE" HEAD)

# 1. Helm-repo chart sources in Application manifests.
for f in $(grep -E '(^|/)app\.yaml$' <<< "$CHANGED"); do
  [ -f "$f" ] && [ "$(yq '.kind' "$f")" = Application ] || continue
  git show "$BASE:$f" > "$WORK/base-app.yaml" 2>/dev/null || continue
  app=$(yq '.metadata.name' "$f")
  n=$(yq '(.spec.sources // [.spec.source]) | length' "$f")
  for ((i = 0; i < n; i++)); do
    s=".spec.sources // [.spec.source] | .[$i]"
    chart=$(yq "$s | .chart // \"\"" "$f")
    [ -n "$chart" ] || continue
    repo=$(yq "$s | .repoURL" "$f")
    new=$(yq "$s | .targetRevision" "$f")
    old=$(CHART=$chart yq '(.spec.sources // [.spec.source])[] | select(.chart == strenv(CHART)) | .targetRevision' "$WORK/base-app.yaml" | head -1)
    [ -n "$old" ] && [ "$old" != "$new" ] || continue
    if ! show_values "$repo" "$chart" "$old" > "$WORK/old.yaml" 2> "$WORK/err" \
       || ! show_values "$repo" "$chart" "$new" > "$WORK/new.yaml" 2>> "$WORK/err"; then
      printf '**Values drift** (chart %s %s → %s): could not fetch chart defaults: %s\n\n' "$chart" "$old" "$new" "$(tail -1 "$WORK/err")" >> "$OUT/$app.md"
      continue
    fi
    files=()
    while IFS= read -r v; do
      [ -n "$v" ] && [ -f "${v#\$values/}" ] && files+=("${v#\$values/}")
    done < <(yq "$s | .helm.valueFiles // [] | .[]" "$f")
    yq -o=json -I=0 "$s | .helm.valuesObject // {}" "$f" > "$WORK/inline.json"
    [ "$(yq "$s | has(\"helm\") and (.helm | has(\"values\"))" "$f")" = true ] \
      && yq "$s | .helm.values" "$f" | yq -o=json -I=0 '.' > "$WORK/inline.json"
    { to_json "${files[@]}"; cat "$WORK/inline.json"; } | jq -s '.[0] * (.[1] // {})' > "$WORK/ov.json"
    drift "$app" "chart $chart $old → $new" "$WORK/old.yaml" "$WORK/new.yaml" "$WORK/ov.json"
  done
done

# 2. Umbrella charts: dependency versions in a Chart.yaml.
for f in $(grep -E '(^|/)Chart\.yaml$' <<< "$CHANGED"); do
  [ -f "$f" ] || continue
  dir=$(dirname "$f")
  git show "$BASE:$f" > "$WORK/base-chart.yaml" 2>/dev/null || continue
  # The Application that renders this directory.
  appfile=""
  for a in $(git ls-files 'kubernetes/*app.yaml' 'kubernetes/**/app.yaml'); do
    if DIR=$dir yq -e '(.spec.sources // [.spec.source])[] | select(.path == strenv(DIR))' "$a" >/dev/null 2>&1; then
      appfile=$a; break
    fi
  done
  app=$([ -n "$appfile" ] && yq '.metadata.name' "$appfile" || basename "$dir")
  files=("$dir/values.yaml")
  if [ -n "$appfile" ]; then
    while IFS= read -r v; do [ -n "$v" ] && files+=("$dir/$v"); done \
      < <(DIR=$dir yq '(.spec.sources // [.spec.source])[] | select(.path == strenv(DIR)) | .helm.valueFiles // [] | .[]' "$appfile")
  fi
  while IFS=$'\t' read -r name new repo key; do
    [ -n "$name" ] || continue
    old=$(NAME=$name yq '.dependencies[] | select(.name == strenv(NAME)) | .version' "$WORK/base-chart.yaml" | head -1)
    [ -n "$old" ] && [ "$old" != "$new" ] || continue
    ok=1
    if [ -f "$dir/charts/$name-$new.tgz" ] && git show "$BASE:$dir/charts/$name-$old.tgz" > "$WORK/old.tgz" 2>/dev/null; then
      helm show values "$WORK/old.tgz" > "$WORK/old.yaml" 2> "$WORK/err" && helm show values "$dir/charts/$name-$new.tgz" > "$WORK/new.yaml" 2>> "$WORK/err" || ok=0
    else
      show_values "$repo" "$name" "$old" > "$WORK/old.yaml" 2> "$WORK/err" && show_values "$repo" "$name" "$new" > "$WORK/new.yaml" 2>> "$WORK/err" || ok=0
    fi
    if [ $ok = 0 ]; then
      printf '**Values drift** (dependency %s %s → %s): could not read chart defaults: %s\n\n' "$name" "$old" "$new" "$(tail -1 "$WORK/err")" >> "$OUT/$app.md"
      continue
    fi
    to_json "${files[@]}" | jq --arg k "$key" '.[$k] // {}' > "$WORK/ov.json"
    drift "$app" "dependency $name $old → $new, values under \`$key:\`" "$WORK/old.yaml" "$WORK/new.yaml" "$WORK/ov.json"
  done < <(yq -r '.dependencies[]? | [.name, .version, .repository, (.alias // .name)] | @tsv' "$f")
done
exit 0
