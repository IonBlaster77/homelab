#!/usr/bin/env bash
#
# Other open PRs that touch the same apps as this one, e.g. a chart bump and
# its image pins that must merge together, or two PRs editing one file.
# An "app" is the nearest directory with an app.yaml above a changed file;
# files outside any app count by their own path.
#
# Usage: related-prs.sh <pr-number> <base-ref>   (run from the repo root) -> markdown on stdout
# Forge-specific: the only script here that calls the GitHub API (gh). A
# Forgejo version needs the same output from Forgejo's PR API.

set -uo pipefail
PR=${1:?usage: related-prs.sh <pr-number> <base-ref>}
BASE=${2:?usage: related-prs.sh <pr-number> <base-ref>}

unit() { # file path -> its app directory, or the path itself
  local d
  d=$(dirname "$1")
  while [ "$d" != . ] && [ "$d" != / ]; do
    [ -f "$d/app.yaml" ] && { echo "$d"; return; }
    d=$(dirname "$d")
  done
  echo "$1"
}

mine=$(git diff --name-only "$BASE" HEAD | while IFS= read -r f; do unit "$f"; done | sort -u)
[ -n "$mine" ] || exit 0

prs=$(gh pr list --state open --limit 100 --json number,title,files \
        --jq ".[] | select(.number != $PR) | [.number, .title, ([.files[].path] | join(\" \"))] | @tsv") || exit 0

out=()
while IFS=$'\t' read -r num title paths; do
  [ -n "$num" ] || continue
  hits=$(for f in $paths; do unit "$f"; done | sort -u | comm -12 - <(echo "$mine"))
  [ -n "$hits" ] && out+=("- #$num $title (shares \`$(echo "$hits" | paste -sd, - | sed 's/,/`, `/g')\`)")
done <<< "$prs"

if [ ${#out[@]} -gt 0 ]; then
  echo "**Related open PRs** (same apps; check whether they must merge together or conflict)"
  printf '%s\n' "${out[@]}"
  echo
fi
