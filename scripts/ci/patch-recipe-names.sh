#!/usr/bin/env bash
#
# Fail before a patched image is built if its recipe mixes versions: `source`
# and `patched` must both be for the version in `upstreamImage`. Otherwise the
# build succeeds and the new image gets the old version's name.
#
#   patch-recipe-names.sh <recipe>...
set -euo pipefail
# The tag of an image reference, or nothing. A registry port is not a tag.
tag() { local r=${1%%@*}; r=${r##*/}; [[ $r != *:* ]] || printf '%s' "${r##*:}"; }
bad=0
fail() { echo "::error file=$1::$2"; bad=1; }
for f in "$@"; do
  up=$(tag "$(yq -r '.upstreamImage // ""' "$f")")
  [ -n "$up" ] || { echo "$f: no upstream version to compare, skipped"; continue; }
  src=$(tag "$(yq -r '.source // ""' "$f")") out=$(tag "$(yq -r '.patched // ""' "$f")")
  [ -z "$src" ] || [ "$src" = "$up" ] || fail "$f" "source is $src but upstreamImage is $up: update source and its digest"
  [[ $out == "$up"-* ]] || fail "$f" "patched is '$out' but must start with '$up-': update the patched name"
done
exit $bad
