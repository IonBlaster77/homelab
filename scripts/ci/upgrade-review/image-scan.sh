#!/usr/bin/env bash
#
# Trivy scan of each changed image, old and new: Critical/High findings fixed
# and introduced by the change, each flagged with CISA KEV (known exploited)
# and FIRST EPSS (probability of exploitation in the next 30 days).
#
# Usage: image-scan.sh <pairs.tsv> <out.jsonl> [base-ref]   (run from the repo root, PR tree)
#   pairs.tsv: app<TAB>old image<TAB>new image ("-" for a missing side; an
#   empty field would collapse, since tab counts as IFS whitespace)
#   out.jsonl: one JSON object per pair (see the jq at the end)
#
# Images CI can't pull: Harbor (registry.jupitertech.net) is LAN-only.
#   - Proxy-cache paths are scanned at their upstream registry
#     (registry.jupitertech.net/dockerhub/x -> docker.io/x, /ghcr/ -> ghcr.io, /quay/ -> quay.io).
#   - Our patched images (homelab/patched/... in Harbor, and their private GHCR
#     copies ghcr.io/ionblaster77/patched/...) are scanned as their upstream
#     image, read from the image's *.patch.yaml ([base-ref] for the old side).
#     The note adds that file's own before/after counts: what patching removes.
#
# MAX_SCANS (default 10) caps distinct images scanned per run. TRIVY_CACHE_DIR
# is honoured. KEV/EPSS lookups are best effort: without network the findings
# are listed without them.
# Needs: trivy, jq, yq, git, curl.

set -uo pipefail
PAIRS=${1:?usage: image-scan.sh <pairs.tsv> <out.jsonl> [base-ref]}
OUT=${2:?usage: image-scan.sh <pairs.tsv> <out.jsonl> [base-ref]}
BASE=${3:-}
MAX_SCANS=${MAX_SCANS:-10}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
: > "$OUT"
count_scans() { find "$WORK" -maxdepth 1 \( -name '*.scan.json' -o -name '*.scan.err' \) | wc -l; }

patch_file() { # patched image, git ref ("" = working tree) -> its *.patch.yaml
  local img=$1 ref=$2 name tag f p
  name=${img##*/patched/}; name=${name%%@*}; tag=${name#*:}; name=${name%%:*}
  files() { git grep -l -E "$1" ${ref:+"$ref"} -- '*.patch.yaml' 2>/dev/null | sed "s|^$ref:||"; }
  # Same digest; else same name and tag (a copy rebuilt under its tag); else the
  # same name, patched from the same upstream version.
  if [[ $img == *@sha256:* ]]; then f=$(files "^patched: .*@${img##*@}" | head -1); fi
  [ -n "${f:-}" ] || f=$(files "^patched: .*/patched/${name//./\\.}:${tag//./\\.}(@|\$)" | head -1)
  if [ -z "$f" ]; then
    while IFS= read -r p; do
      [ -n "$p" ] && [ "$(show "$p" "$ref" | yq '.upstreamImage // "" | sub("@.*", "") | sub(".*:", "")')" = "${tag%-patched.*}" ] && { f=$p; break; }
    done < <(files "^patched: .*/patched/${name//./\\.}[:@]")
  fi
  echo "$f"
}
show() { if [ -n "$2" ]; then git show "$2:$1"; else cat "$1"; fi; }

resolve() { # image side(old|new) -> "scan-ref<TAB>note" (empty ref: can't scan)
  local img=$1 side=$2 ref="" f up counts rest
  case $img in
    registry.jupitertech.net/homelab/patched/*|ghcr.io/ionblaster77/patched/*|registry.jupitertech.net/ghcr/ionblaster77/patched/*)
      [ "$side" = old ] && ref=$BASE
      f=$(patch_file "$img" "$ref")
      up=$([ -n "$f" ] && show "$f" "$ref" | yq '.upstreamImage // ""')
      if [ -n "$up" ]; then
        counts=$(show "$f" "$ref" | yq '.results | select(.before.fixable != null and .after.fixable != null) | "\(.before.fixable) → \(.after.fixable)"')
        printf '%s\t%s\n' "$up" "$side is our patched image: scanned its upstream \`$up\`. ${counts:+Patching took its fixable Critical/High findings from $counts }(\`$f\`)."
      else printf '\t%s\n' "patched image with no matching *.patch.yaml"; fi ;;
    registry.jupitertech.net/dockerhub/*) rest=${img#registry.jupitertech.net/dockerhub/}; printf 'docker.io/%s\t\n' "$rest" ;;
    registry.jupitertech.net/ghcr/*) rest=${img#registry.jupitertech.net/ghcr/}; printf 'ghcr.io/%s\t\n' "$rest" ;;
    registry.jupitertech.net/quay/*) rest=${img#registry.jupitertech.net/quay/}; printf 'quay.io/%s\t\n' "$rest" ;;
    registry.jupitertech.net/*) printf '\t%s\n' "in our LAN-only registry, not scannable from CI" ;;
    *) printf '%s\t\n' "$img" ;;
  esac
}

scan() { # ref -> path of findings JSON (array), or empty on failure
  local ref=$1 key
  key=$(printf '%s' "$ref" | sha1sum | cut -c1-16)
  if [ ! -f "$WORK/$key.scan.json" ] && [ ! -f "$WORK/$key.scan.err" ]; then
    if [ "$(count_scans)" -ge "$MAX_SCANS" ]; then echo "skipped: more than $MAX_SCANS images in this PR" > "$WORK/$key.scan.err"
    elif trivy image --quiet --format json --scanners vuln --severity CRITICAL,HIGH --timeout 10m "$ref" > "$WORK/$key.raw" 2> "$WORK/$key.log"; then
      jq '[.Results[]? | .Target as $t | .Vulnerabilities[]?
           | {id: .VulnerabilityID, pkg: .PkgName, sev: .Severity, installed: .InstalledVersion, fixed: (.FixedVersion // "")}]
          | unique_by([.id, .pkg])' "$WORK/$key.raw" > "$WORK/$key.scan.json" || echo "could not read Trivy output" > "$WORK/$key.scan.err"
    else
      grep -m1 -oE '(FATAL|ERROR).*' "$WORK/$key.log" | cut -c1-200 > "$WORK/$key.scan.err"
      [ -s "$WORK/$key.scan.err" ] || echo "trivy failed" > "$WORK/$key.scan.err"
    fi
  fi
  [ -f "$WORK/$key.scan.json" ] && echo "$WORK/$key.scan.json" || { echo "ERR:$(cat "$WORK/$key.scan.err")"; }
}

while IFS=$'\t' read -r app old new; do
  [ -n "$app" ] || continue
  [ "$old" = - ] && old=""
  [ "$new" = - ] && new=""
  o_ref="" o_note="" n_ref="" n_note=""
  [ -n "$old" ] && IFS=$'\t' read -r o_ref o_note < <(resolve "$old" old)
  [ -n "$new" ] && IFS=$'\t' read -r n_ref n_note < <(resolve "$new" new)
  o_res=""; n_res=""
  [ -n "$o_ref" ] && o_res=$(scan "$o_ref")
  [ -n "$n_ref" ] && n_res=$(scan "$n_ref")
  oj='null'; nj='null'; errs=()
  case $o_res in ERR:*) errs+=("old: ${o_res#ERR:}") ;; ?*) oj=$(cat "$o_res") ;; esac
  case $n_res in ERR:*) errs+=("new: ${n_res#ERR:}") ;; ?*) nj=$(cat "$n_res") ;; esac
  [ -n "$old" ] && [ -z "$o_ref" ] && errs+=("old: $o_note")
  [ -n "$new" ] && [ -z "$n_ref" ] && errs+=("new: $n_note")
  note=$( { [ -n "$o_ref" ] && echo "$o_note"; [ -n "$n_ref" ] && echo "$n_note"; } | grep -v '^$' | sort -u | paste -sd' ' -)
  jq -cn --arg app "$app" --arg old "$old" --arg new "$new" --argjson o "$oj" --argjson n "$nj" \
     --arg note "$note" --arg err "$(printf '%s; ' "${errs[@]}" | sed 's/; $//')" '
    def k: "\(.id) \(.pkg)";
    # Distinct CVEs per severity (one CVE often hits several packages).
    def counts: {critical: map(select(.sev == "CRITICAL") | .id) | unique | length, high: map(select(.sev == "HIGH") | .id) | unique | length};
    { app: $app, old: $old, new: $new, note: $note, error: $err,
      old_counts: (if $o then $o | counts else null end),
      new_counts: (if $n then $n | counts else null end),
      fixed: (if $o and $n then ($n | map({(k): true}) | add // {}) as $nk | $o | map(select($nk[k] | not)) else [] end),
      introduced: (if $o and $n then ($o | map({(k): true}) | add // {}) as $ok | $n | map(select($ok[k] | not))
                   elif $n and ($old == "") then $n else [] end) }' >> "$OUT"
done < "$PAIRS"

# KEV and EPSS for every CVE mentioned.
jq -r '(.fixed + .introduced)[].id | select(startswith("CVE-"))' "$OUT" | sort -u > "$WORK/cves"
echo '[]' > "$WORK/kev.json"; echo '{}' > "$WORK/epss.json"
if [ -s "$WORK/cves" ]; then
  curl -sfL --max-time 60 https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json \
    | jq '[.vulnerabilities[].cveID]' > "$WORK/kev.tmp" 2>/dev/null && mv "$WORK/kev.tmp" "$WORK/kev.json"
  : > "$WORK/epss.lines"
  split -l 50 "$WORK/cves" "$WORK/cvechunk."
  for c in "$WORK"/cvechunk.*; do
    curl -sfL --max-time 30 "https://api.first.org/data/v1/epss?cve=$(paste -sd, "$c")" \
      | jq -c '.data[]? | {(.cve): (.epss | tonumber)}' >> "$WORK/epss.lines" 2>/dev/null
  done
  jq -s 'add // {}' "$WORK/epss.lines" > "$WORK/epss.json"
fi
jq -c --slurpfile kev "$WORK/kev.json" --slurpfile epss "$WORK/epss.json" '
  ($kev[0] | map({(.): true}) | add // {}) as $kevs
  | def enrich: map(. + {kev: ($kevs[.id] == true), epss: $epss[0][.id]})
              | sort_by([(if .kev then 0 else 1 end), (if .sev == "CRITICAL" then 0 else 1 end), -(.epss // 0)]);
  .fixed |= enrich | .introduced |= enrich' "$OUT" > "$WORK/out" && mv "$WORK/out" "$OUT"
echo "image pairs: $(wc -l < "$OUT"), images scanned: $(count_scans), CVEs: $(wc -l < "$WORK/cves")"
