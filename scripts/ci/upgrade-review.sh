#!/usr/bin/env bash
#
# Upgrade review: the facts needed to decide on an update PR, worked out from
# the rendered manifests at base and PR (render-apps.sh output). Phase 1 of
# docs/projects/upgrade-automation.md. Deterministic: no network except chart
# defaults for values drift and the forge API for related PRs. Advisory.
#
# Usage: upgrade-review.sh <base-rendered> <head-rendered> <report.md> [base-ref]
#   [base-ref] enables values drift (chart bumps). PR_NUMBER (env) plus a
#   working `gh` enables related PRs. Run from the repo root.
#
# Per changed app (upgrade-review/facts.jq + report.jq):
#   images      container images that change (old → new)
#   restarts    workloads whose pod template changes, with strategy and
#               replicas; Recreate or a single replica means downtime
#   immutable   fields the API server won't change in place (selectors,
#               StatefulSet volumeClaimTemplates/serviceName, non-hook Job
#               templates, PVC class/modes, Service clusterIP, immutable
#               ConfigMaps/Secrets): the sync fails until the object is recreated
#   security    RBAC rules and bindings, privileged/escalation/capabilities,
#               root, host namespaces, hostPath, new containers, ports,
#               service account (added and removed)
# Plus values drift (upgrade-review/values-drift.sh) and related open PRs
# (upgrade-review/related-prs.sh).
#
# Exit code: 1 when an immutable field changes or an override is lost to
# values drift (the workflow keeps it advisory), else 0.
# Needs: yq (mikefarah v4), jq, git; helm for values drift; gh for related PRs.

set -uo pipefail
BASE_R=${1:?usage: upgrade-review.sh <base-rendered> <head-rendered> <report.md> [base-ref]}
HEAD_R=${2:?usage: upgrade-review.sh <base-rendered> <head-rendered> <report.md> [base-ref]}
REPORT=${3:?usage: upgrade-review.sh <base-rendered> <head-rendered> <report.md> [base-ref]}
BASE_REF=${4:-}
LIB=$(cd "$(dirname "$0")" && pwd)/upgrade-review
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
status=0

facts() { # rendered file -> facts JSON on stdout
  if [ -f "$1" ] && yq -o=json -I=0 '.' "$1" > "$WORK/objs.json" 2> "$WORK/err"; then
    jq -cs -f "$LIB/facts.jq" "$WORK/objs.json"
  else
    [ -f "$1" ] && echo "::warning title=upgrade-review::could not parse $(basename "$1"): $(tail -1 "$WORK/err")" >&2
    echo '[]'
  fi
}

# Values drift first: an app can have drift with no rendered change.
DRIFT="$WORK/drift"
mkdir -p "$DRIFT"
[ -n "$BASE_REF" ] && bash "$LIB/values-drift.sh" "$BASE_REF" "$DRIFT"

apps=$( { ls "$BASE_R" "$HEAD_R" "$DRIFT" 2>/dev/null; } | grep -E '\.(yaml|md)$' | grep -v '^_' | sed -E 's/\.(yaml|md)$//' | sort -u)
: > "$WORK/results.json"
for app in $apps; do
  b="$BASE_R/$app.yaml" h="$HEAD_R/$app.yaml"
  if [ -f "$b" ] && [ -f "$h" ] && cmp -s "$b" "$h" && [ ! -f "$DRIFT/$app.md" ]; then continue; fi
  facts "$b" > "$WORK/b.json"
  facts "$h" > "$WORK/h.json"
  jq -c --arg app "$app" --slurpfile base "$WORK/b.json" --slurpfile head "$WORK/h.json" \
     -n -f "$LIB/report.jq" > "$WORK/r.json" || { echo "::warning title=upgrade-review::$app: report failed" >&2; continue; }
  removed=$(cat "$DRIFT/$app.removed" 2>/dev/null || echo 0)
  state=both
  [ -f "$b" ] || state=added
  [ -f "$h" ] || state=removed
  jq -c --arg drift "$(cat "$DRIFT/$app.md" 2>/dev/null)" --argjson lost "$removed" --arg state "$state" \
     '. + {drift: $drift, lost: $lost, state: $state}' "$WORK/r.json" >> "$WORK/results.json"
done

# Patched images (docs/projects/image-patching.md): Renovate bumps
# upstreamImage in a *.patch.yaml, but the cluster runs `patched`. Until
# patch-image is re-run for the new version, merging deploys nothing.
if [ -n "$BASE_REF" ]; then
  git diff --name-only "$BASE_REF" HEAD | grep -E '\.patch\.yaml$' | while IFS= read -r f; do
    [ -f "$f" ] || continue
    up=$(yq '.upstreamImage // ""' "$f")
    patched=$(yq '.patched // ""' "$f")
    uptag=${up##*:}
    ptag=${patched%%@*}; ptag=${ptag##*:}; ptag=${ptag%-patched.*}
    if [ "$uptag" != "$ptag" ]; then
      echo "- ⚠️ \`$f\`: upstream is now \`$uptag\` but the image we run is still patched from \`$ptag\`. Merging deploys nothing until \`patch-image\` is re-run for \`$uptag\` and \`patched\` (plus the .txt files) is updated in this PR."
      echo "::warning title=upgrade-review patched image::$f: upstream $uptag, patched image still from $ptag (re-run patch-image)" >&2
    else
      echo "- ✅ \`$f\`: patched image matches upstream \`$uptag\`."
    fi
  done > "$WORK/patched.items"
  if [ -s "$WORK/patched.items" ]; then
    { echo "**Patched images**"; cat "$WORK/patched.items"; echo; } > "$WORK/patched.md"
  fi
fi

{
  echo "### Upgrade review"
  echo
  doc=docs/projects/upgrade-automation.md
  [ -n "${GITHUB_REPOSITORY:-}" ] && doc="${GITHUB_SERVER_URL:-https://github.com}/$GITHUB_REPOSITORY/blob/main/$doc"
  echo "Facts for deciding on this change, worked out from the rendered manifests ([how it works]($doc)). Advisory."
  echo
  if [ ! -s "$WORK/results.json" ]; then
    echo "No rendered app changes."
    echo
  else
    echo "| app | images | restarts | downtime | immutable | security +/- | values drift |"
    echo "|---|---|---|---|---|---|---|"
    jq -r '
      def n(x; warn): if x == 0 then "–" elif warn then "⚠️ \(x)" else "\(x)" end;
      "| \(.app)\(if .state == "added" then " (new)" elif .state == "removed" then " (removed)" else "" end) | \(n(.images; false)) | \(n(.restarts; false)) | \(n(.downtime; true)) | \(if .immutable > 0 then "⛔ \(.immutable)" else "–" end) | \(if .security_added + .security_removed == 0 then "–" else "\(if .security_added > 0 then "🔐 " else "" end)+\(.security_added) / -\(.security_removed)" end) | \(if .drift == "" then "–" elif .lost > 0 then "⚠️ \(.lost) lost" else "checked" end) |"' "$WORK/results.json"
    echo
    jq -r 'select(.md != "" or .drift != "") | "#### \(.app)\n\n\(.md)\(if .drift != "" then "\n\n" + .drift else "" end)\n"' "$WORK/results.json"
  fi
  [ -s "$WORK/patched.md" ] && cat "$WORK/patched.md"
  if [ -n "${PR_NUMBER:-}" ] && [ -n "$BASE_REF" ] && command -v gh >/dev/null; then
    bash "$LIB/related-prs.sh" "$PR_NUMBER" "$BASE_REF"
  fi
} > "$REPORT"

# Annotations for the things that break a sync or silently drop a setting.
if [ -s "$WORK/results.json" ]; then
  while IFS=$'\t' read -r app imm lost; do
    [ "$imm" -gt 0 ] && { echo "::warning title=upgrade-review immutable::$app: $imm immutable field change(s); the sync fails until the object is recreated"; status=1; }
    [ "$lost" -gt 0 ] && { echo "::warning title=upgrade-review values drift::$app: $lost override(s) set keys the new chart no longer has"; status=1; }
  done < <(jq -r '[.app, .immutable, .lost] | @tsv' "$WORK/results.json")
fi
echo "apps reviewed: $(wc -l < "$WORK/results.json")"
exit $status
