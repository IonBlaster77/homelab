#!/usr/bin/env bash
#
# Migration check for one app: for each changed image listed in the app's
# upgrade.yaml (risk.migrations), compare the upstream migration paths
# between the old and new release tags. Content hashes via the GitHub
# contents API, so tags on release branches compare correctly.
#
# Usage: migrations.sh <app> <image-pairs.json>   (run from the repo root, PR tree)
#   image-pairs.json: [{from, to}] for this app (report.jq's image_pairs)
#   stdout: {configured: bool, checks: [{source, from, to, compare,
#            paths: [{path, changed, entries, error}]}]}
# The upgrade.yaml next to the app's app.yaml (matched by metadata.name).
# Calls GitHub's API for the upstream repos (gh; a token avoids the
# unauthenticated rate limit). Needs: gh, yq, jq.

set -uo pipefail
APP=${1:?usage: migrations.sh <app> <image-pairs.json>}
PAIRS=${2:?usage: migrations.sh <app> <image-pairs.json>}

appfile=""
for a in $(git ls-files 'kubernetes/*app.yaml' 'kubernetes/**/app.yaml'); do
  [ "$(yq '.metadata.name' "$a")" = "$APP" ] && { appfile=$a; break; }
done
cfg=$(dirname "${appfile:-/nonexistent/x}")/upgrade.yaml
if [ -z "$appfile" ] || [ ! -f "$cfg" ] || [ "$(yq '.risk.migrations // [] | length' "$cfg")" = 0 ]; then
  echo '{"configured": false, "checks": []}'
  exit 0
fi

name() { # image -> name without registry, tag or digest
  local n=${1%%@*}
  n=${n%:*}
  case ${n%%/*} in *.*|*:*|localhost) n=${n#*/} ;; esac
  echo "$n"
}
version() { # image -> leading version number of its tag, v dropped
  local t=${1%%@*}
  t=${t##*:}
  [[ $t =~ ^v?([0-9]+(\.[0-9]+)*) ]] && echo "${BASH_REMATCH[1]}"
}
entry_sha() { # repo path ref -> sha of that file/dir at ref (empty if missing)
  gh api "repos/$1/contents/$(dirname "$2")?ref=$3" --jq ".[] | select(.name == \"$(basename "$2")\") | .sha" 2>/dev/null
}
listing() { # repo path ref -> "name sha" lines of a directory
  gh api "repos/$1/contents/$2?ref=$3" --jq 'if type == "array" then .[] | "\(.name) \(.sha)" else empty end' 2>/dev/null | sort
}

checks=()
seen=""
n=$(yq '.risk.migrations | length' "$cfg")
for ((i = 0; i < n; i++)); do
  src=$(yq ".risk.migrations[$i].source" "$cfg")
  fmt=$(yq ".risk.migrations[$i].tagFormat // \"v{version}\"" "$cfg")
  mapfile -t imgs < <(yq ".risk.migrations[$i].images[]" "$cfg")
  mapfile -t paths < <(yq ".risk.migrations[$i].paths[]" "$cfg")
  while IFS=$'\t' read -r from to; do
    [ "$from" != - ] && [ "$to" != - ] || continue
    nm=$(name "$to") match=""
    for m in "${imgs[@]}"; do [[ $nm == "$m" || $nm == */"$m" ]] && match=1; done
    [ -n "$match" ] || continue
    ov=$(version "$from") nv=$(version "$to")
    [ -n "$ov" ] && [ -n "$nv" ] && [ "$ov" != "$nv" ] || continue
    oref=${fmt//\{version\}/$ov} nref=${fmt//\{version\}/$nv}
    case " $seen " in *" $src@$oref..$nref "*) continue ;; esac
    seen="$seen $src@$oref..$nref"
    pj=()
    for p in "${paths[@]}"; do
      os=$(entry_sha "$src" "$p" "$oref") ns=$(entry_sha "$src" "$p" "$nref")
      if [ -z "$os" ] || [ -z "$ns" ]; then
        pj+=("$(jq -cn --arg p "$p" --arg e "not found at $([ -z "$os" ] && echo "$oref ")$([ -z "$ns" ] && echo "$nref")" '{path: $p, changed: null, entries: [], error: $e}')")
      elif [ "$os" = "$ns" ]; then
        pj+=("$(jq -cn --arg p "$p" '{path: $p, changed: false, entries: [], error: ""}')")
      else
        ents=$(comm -13 <(listing "$src" "$p" "$oref") <(listing "$src" "$p" "$nref") | awk '{print $1}' | jq -Rcs 'split("\n") | map(select(. != ""))')
        pj+=("$(jq -cn --arg p "$p" --argjson e "${ents:-[]}" '{path: $p, changed: true, entries: $e, error: ""}')")
      fi
    done
    checks+=("$(printf '%s\n' "${pj[@]}" | jq -cs --arg s "$src" --arg o "$oref" --arg n "$nref" \
      '{source: $s, from: $o, to: $n, compare: "https://github.com/\($s)/compare/\($o)...\($n)", paths: .}')")
  done < <(jq -r '.[] | [.from // "-", .to // "-"] | @tsv' "$PAIRS")
done
printf '%s\n' "${checks[@]}" | jq -cs '{configured: true, checks: map(select(. != null))}'
