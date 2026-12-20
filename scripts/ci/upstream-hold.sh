#!/usr/bin/env bash
#
# Run scripts/ci/upstream-deps.py for PRs and keep the `upstream-hold` label
# and one explaining comment in step with it.
#
#   upstream-hold.sh pr <number> [ref]   one PR (the workflow's pull_request
#                                        job; ref defaults to HEAD, the merge
#                                        commit). Exits with the check's
#                                        result, so a held PR's check is red.
#   upstream-hold.sh recheck             every open PR against current main
#                                        (the daily run). Lifts holds once main
#                                        or upstream catches up; always exits 0.
#
# Only this script adds or removes the label (pr-labels.sh leaves labels
# outside its own set alone). The comment (marker <!-- upstream-deps -->) is
# posted when a PR is first held and updated when it changes or clears.
# Upstream data that can't be read (checker exit 2) is a warning and leaves
# the label as it is. DRY_RUN=1 prints the changes instead of making them.
#
# Forge-specific (GitHub via gh), like pr-labels.sh. Needs: gh, git, python3.

set -uo pipefail
LABEL=upstream-hold
COLOR=5319e7
DESC="Blocked by an upstream dependency (upstream-deps check); cleared automatically"
MARK="<!-- upstream-deps -->"
REPO=${GITHUB_REPOSITORY:-IonBlaster77/homelab}
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
export UPSTREAM_CACHE=${UPSTREAM_CACHE:-$WORK/cache}
mkdir -p "$UPSTREAM_CACHE"

act() { # run a change, or print it under DRY_RUN
  if [ "${DRY_RUN:-}" = 1 ]; then echo "  DRY_RUN: $*" >&2; else "$@"; fi
}

apply() { # <pr> <status 0|1> <report>
  local pr=$1 st=$2 rep=$3 have id old body
  have=$(gh api "repos/$REPO/issues/$pr/labels" --jq ".[] | select(.name == \"$LABEL\") | .name" 2>/dev/null)
  if [ "$st" = 1 ] && [ -z "$have" ]; then
    act gh label create "$LABEL" -R "$REPO" --color "$COLOR" --description "$DESC" >/dev/null 2>&1
    act gh api -X POST "repos/$REPO/issues/$pr/labels" -f "labels[]=$LABEL" >/dev/null && echo "  #$pr: added $LABEL"
  elif [ "$st" = 0 ] && [ -n "$have" ]; then
    act gh api -X DELETE "repos/$REPO/issues/$pr/labels/$LABEL" >/dev/null && echo "  #$pr: removed $LABEL"
  fi

  id=$(gh api "repos/$REPO/issues/$pr/comments" --paginate \
         --jq ".[] | select(.user.login == \"github-actions[bot]\" and (.body | startswith(\"$MARK\"))) | .id" 2>/dev/null | head -1)
  [ "$st" = 0 ] && [ -z "$id" ] && return 0   # never held: no comment
  body=$(jq -Rs '{body: .}' < "$rep")
  if [ -n "$id" ]; then
    old=$(gh api "repos/$REPO/issues/comments/$id" --jq .body 2>/dev/null)
    [ "$old" = "$(cat "$rep")" ] && return 0
    act gh api -X PATCH "repos/$REPO/issues/comments/$id" --input - <<< "$body" >/dev/null && echo "  #$pr: updated comment"
  else
    act gh api -X POST "repos/$REPO/issues/$pr/comments" --input - <<< "$body" >/dev/null && echo "  #$pr: posted comment"
  fi
}

check() { # <pr> <ref> [--annotate]; prints the checker's output, returns its status
  local pr=$1 ref=$2; shift 2
  python3 "$HERE/upstream-deps.py" --ref "$ref" --report "$WORK/$pr.md" "$@"
}

case ${1:-} in
  pr)
    pr=${2:?usage: upstream-hold.sh pr <number> [ref]}
    check "$pr" "${3:-HEAD}" --annotate
    st=$?
    [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -s "$WORK/$pr.md" ] && cat "$WORK/$pr.md" >> "$GITHUB_STEP_SUMMARY"
    if [ "$st" = 2 ]; then
      echo "::warning title=upstream-deps::upstream data unavailable; the $LABEL label was left as it is"
      exit 0
    fi
    apply "$pr" "$st" "$WORK/$pr.md"
    exit "$st"
    ;;
  recheck)
    prs=$(gh pr list -R "$REPO" --state open --limit 300 --json number --jq '.[].number')
    # Reading a PR makes GitHub refresh its refs/pull/<n>/merge against the
    # current base, which is what the re-check should see.
    for pr in $prs; do gh api "repos/$REPO/pulls/$pr" --jq .mergeable >/dev/null 2>&1; done
    sleep 10
    for pr in $prs; do
      if ! git fetch -q --depth=2 origin "+refs/pull/$pr/merge:refs/upstream-deps/$pr" 2>/dev/null; then
        echo "#$pr: no merge commit (conflicts?), skipped"
        continue
      fi
      check "$pr" "refs/upstream-deps/$pr" > "$WORK/$pr.log" 2>&1
      st=$?
      case $st in
        0) echo "#$pr: clear" ;;
        1) echo "#$pr: held ($(grep -c '^HOLD' "$WORK/$pr.log"))"; grep '^HOLD' "$WORK/$pr.log" | sed 's/^/  /' ;;
        *) echo "#$pr: upstream data unavailable, label left as it is"; grep '::warning' "$WORK/$pr.log" | sed 's/^/  /'; continue ;;
      esac
      apply "$pr" "$st" "$WORK/$pr.md"
    done
    exit 0
    ;;
  *)
    echo "usage: upstream-hold.sh pr <number> [ref] | recheck" >&2
    exit 2
    ;;
esac
