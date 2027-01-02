#!/usr/bin/env bash
#
# Upgrade review: the facts needed to decide on an update PR, worked out from
# the rendered manifests at base and PR (render-apps.sh output). Phases 1-2
# of docs/projects/upgrade-automation.md. Deterministic: the network is used
# only for chart defaults, image scans, KEV/EPSS, upstream migration paths and
# the forge API. Advisory.
#
# Usage: upgrade-review.sh <base-rendered> <head-rendered> <report.md> [base-ref]
#   [base-ref] enables values drift (chart bumps) and the patched-image check.
#   PR_NUMBER (env) plus a working `gh` enables related PRs.
#   SCAN_IMAGES=0 skips Trivy (on by default when trivy is installed).
#   LABELS_OUT=<file> receives the PR labels the review implies (one per line).
#   Run from the repo root.
#
# Per changed app (upgrade-review/facts.jq + report.jq):
#   images      container images that change (old → new), CNPG databases' too
#   restarts    workloads whose pod template changes, with strategy and
#               replicas; Recreate or a single replica means downtime, and so
#               does a CNPG database (short interruption at the switchover)
#   immutable   fields the API server won't change in place (selectors,
#               StatefulSet volumeClaimTemplates/serviceName, non-hook Job
#               templates, PVC class/modes, Service clusterIP, immutable
#               ConfigMaps/Secrets): the sync fails until the object is recreated
#   security    RBAC rules and bindings, privileged/escalation/capabilities,
#               root, host namespaces, hostPath, new containers, ports,
#               service account (added and removed)
# Plus values drift (upgrade-review/values-drift.sh), related open PRs
# (upgrade-review/related-prs.sh), and phase 2 (upgrade-review/extras.jq):
#   vulns       Trivy, old vs new image: Critical/High fixed and introduced,
#               with KEV and EPSS (upgrade-review/image-scan.sh)
#   migrations  upstream migration paths compared between the old and new
#               release, for apps whose upgrade.yaml lists them
#               (upgrade-review/migrations.sh)
#   rollback    clean revert, revert with data kept, or one-way (migrations)
#
# Exit code: 1 when an immutable field changes or an override is lost to
# values drift (the workflow keeps it advisory), else 0.
# Needs: yq (mikefarah v4), jq, git; helm for values drift; gh for related PRs
# and migrations; trivy and curl for scans.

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
    oldup=$(git show "$BASE_REF:$f" 2>/dev/null | yq '.upstreamImage // ""')
    [ -n "$oldup" ] && [ "$oldup" != "$up" ] && printf 'patch:%s\t%s\t%s\n' "$f" "$oldup" "$up" >> "$WORK/patch-pairs.tsv"
    if [ "$uptag" != "$ptag" ]; then
      echo "- ⚠️ \`$f\`: upstream is now \`$uptag\` but the image we run is still patched from \`$ptag\`. Merging deploys nothing until \`patch-image\` is re-run for \`$uptag\` and \`patched\` (plus the .txt files) is updated in this PR."
      echo "::warning title=upgrade-review patched image::$f: upstream $uptag, patched image still from $ptag (re-run patch-image)" >&2
      printf '%s\t%s\t%s\n' "$f" "$ptag" "$uptag" >> "$WORK/stale.tsv"
    else
      echo "- ✅ \`$f\`: patched image matches upstream \`$uptag\`."
    fi
  done > "$WORK/patched.items"
fi

# Phase 2: image scans and migration checks, then rollback cost (extras.jq).
# "-" for a missing side: bash `read` with IFS=tab collapses empty fields.
jq -r '.app as $a | .image_pairs[] | [$a, .from // "-", .to // "-"] | @tsv' "$WORK/results.json" > "$WORK/pairs.tsv" 2>/dev/null
cat "$WORK/patch-pairs.tsv" >> "$WORK/pairs.tsv" 2>/dev/null
: > "$WORK/scan.jsonl"
if [ -s "$WORK/pairs.tsv" ] && [ "${SCAN_IMAGES:-1}" = 1 ] && command -v trivy >/dev/null; then
  bash "$LIB/image-scan.sh" "$WORK/pairs.tsv" "$WORK/scan.jsonl" "$BASE_REF" >&2
fi
: > "$WORK/results2.json"
echo '{}' > "$WORK/shown.json" # image pair -> first app that lists its CVEs
while IFS= read -r r; do
  app=$(jq -r .app <<< "$r")
  jq -c .image_pairs <<< "$r" > "$WORK/ip.json"
  mig='{"configured": false, "checks": []}'
  if [ "$(jq length "$WORK/ip.json")" -gt 0 ] && command -v gh >/dev/null; then
    mig=$(bash "$LIB/migrations.sh" "$app" "$WORK/ip.json") || mig='{"configured": false, "checks": []}'
  fi
  jq -c --arg a "$app" --slurpfile shown "$WORK/shown.json" \
     'select(.app == $a) | . + {shown_in: $shown[0]["\(.old) \(.new)"]}' "$WORK/scan.jsonl" > "$WORK/appscan.jsonl"
  jq -cs --arg a "$app" --slurpfile shown "$WORK/shown.json" \
     '(map({("\(.old) \(.new)"): $a}) | add // {}) + $shown[0]' "$WORK/appscan.jsonl" > "$WORK/shown.new" && mv "$WORK/shown.new" "$WORK/shown.json"
  jq -c --argjson mig "$mig" --slurpfile scans "$WORK/appscan.jsonl" \
     '. + {migrations: $mig, vulns: $scans} | . as $r | $r' <<< "$r" | jq -c -f "$LIB/extras.jq" >> "$WORK/results2.json"
done < "$WORK/results.json"
mv "$WORK/results2.json" "$WORK/results.json"

# Patched images: the check above plus the upstream scan, when Renovate moved it.
if [ -s "$WORK/patched.items" ]; then
  {
    echo "**Patched images**"
    cat "$WORK/patched.items"
    echo
    jq -c 'select(.app | startswith("patch:")) | {app: "", vulns: [.], stateful: false, state_kinds: []}' "$WORK/scan.jsonl" \
      | jq -r -f "$LIB/extras.jq" | jq -rs 'map(.md2 | split("\n**Rollback:**")[0]) | join("\n")' 2>/dev/null
  } > "$WORK/patched.md"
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
    echo "| app | images | restarts | downtime | immutable | security +/- | values drift | vulns fixed / new | rollback |"
    echo "|---|---|---|---|---|---|---|---|---|"
    jq -r '
      def n(x; warn): if x == 0 then "–" elif warn then "⚠️ \(x)" else "\(x)" end;
      "| \(.app)\(if .state == "added" then " (new)" elif .state == "removed" then " (removed)" else "" end) | \(n(.images; false)) | \(n(.restarts; false)) | \(n(.downtime; true)) | \(if .immutable > 0 then "⛔ \(.immutable)" else "–" end) | \(if .security_added + .security_removed == 0 then "–" else "\(if .security_added > 0 then "🔐 " else "" end)+\(.security_added) / -\(.security_removed)" end) | \(if .drift == "" then "–" elif .lost > 0 then "⚠️ \(.lost) lost" else "checked" end) | \(if .vuln_scanned == 0 then "–" else "\(if .vuln_fixed_kev > 0 then "🔥 " else "" end)-\(.vuln_fixed) / \(if .vuln_introduced > 0 then "⚠️ " else "" end)+\(.vuln_introduced)" end) | \(if .rollback == "migrations" then "⚠️ migrations" elif .rollback == "data" then "revert, data stays" else "revert" end) |"' "$WORK/results.json"
    echo
    jq -r '"#### \(.app)\n\n\(.md)\(if .drift != "" then "\n\n" + .drift else "" end)\n\n\(.md2)\n"' "$WORK/results.json"
  fi
  [ -s "$WORK/patched.md" ] && cat "$WORK/patched.md"
  if [ -n "${PR_NUMBER:-}" ] && [ -n "$BASE_REF" ] && command -v gh >/dev/null; then
    bash "$LIB/related-prs.sh" "$PR_NUMBER" "$BASE_REF" | tee "$WORK/related.md"
  fi
} > "$REPORT"

# The same facts for Atlas, as one hidden line at the top (data.jq).
touch "$WORK/stale.tsv" "$WORK/related.md"
# Code in services/<name>/ only runs once that image is rebuilt and its tag moved.
{ [ -n "$BASE_REF" ] && git diff --name-only "$BASE_REF" HEAD | sed -nE 's|^services/([^/]+)/.*|\1|p' | sort -u; } > "$WORK/builds"
if jq -rs --slurpfile scans "$WORK/scan.jsonl" --rawfile stale "$WORK/stale.tsv" --rawfile builds "$WORK/builds" \
     --rawfile related "$WORK/related.md" -f "$LIB/data.jq" "$WORK/results.json" > "$WORK/data.md"; then
  cat "$WORK/data.md" "$REPORT" > "$WORK/report" && cp "$WORK/report" "$REPORT"
else
  echo "::warning title=upgrade-review::could not write the data line for Atlas" >&2
fi

# Labels for the PR list (pr-labels.sh applies them).
if [ -n "${LABELS_OUT:-}" ]; then
  {
    jq -r 'select(.downtime > 0) | "downtime"' "$WORK/results.json"
    jq -r 'select(.mig_changed) | "migrations"' "$WORK/results.json"
    jq -r 'select(.vuln_fixed_kev > 0) | "kev-fix"' "$WORK/results.json"
    jq -r 'select(.vuln_introduced > 0) | "new-vulns"' "$WORK/results.json"
    jq -r 'select(.immutable > 0) | "immutable-change"' "$WORK/results.json"
    jq -r 'select(.lost > 0) | "values-drift"' "$WORK/results.json"
    jq -r 'select(.app | startswith("patch:")) | select((.fixed | map(select(.kev)) | length) > 0) | "kev-fix"' "$WORK/scan.jsonl"
    grep -q '⚠️' "$WORK/patched.items" 2>/dev/null && echo stale-patch
    [ -s "$WORK/related.md" ] && echo related-prs
  } | sort -u > "$LABELS_OUT"
fi

# Annotations for the things that break a sync or silently drop a setting.
if [ -s "$WORK/results.json" ]; then
  while IFS=$'\t' read -r app imm lost; do
    [ "$imm" -gt 0 ] && { echo "::warning title=upgrade-review immutable::$app: $imm immutable field change(s); the sync fails until the object is recreated"; status=1; }
    [ "$lost" -gt 0 ] && { echo "::warning title=upgrade-review values drift::$app: $lost override(s) set keys the new chart no longer has"; status=1; }
  done < <(jq -r '[.app, .immutable, .lost] | @tsv' "$WORK/results.json")
fi
echo "apps reviewed: $(wc -l < "$WORK/results.json")"
exit $status
