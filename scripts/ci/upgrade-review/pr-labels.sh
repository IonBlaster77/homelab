#!/usr/bin/env bash
#
# Set the upgrade-review labels on a PR: add the ones in <labels-file>,
# remove the other managed ones, so the PR list works as a triage view.
# Labels outside the managed set (Renovate's, people's) are never touched.
#
# Usage: pr-labels.sh <pr-number> <labels-file>   (one label per line)
# Forge-specific (GitHub via gh), like related-prs.sh and the workflow's
# comment step. A Forgejo version needs the same calls on Forgejo's API.

set -uo pipefail
PR=${1:?usage: pr-labels.sh <pr-number> <labels-file>}
FILE=${2:?usage: pr-labels.sh <pr-number> <labels-file>}

# name|colour|description
MANAGED='downtime|fbca04|Upgrade review: a workload restarts with downtime
migrations|d93f0b|Upgrade review: upstream database migrations change; rollback needs a backup
kev-fix|0e8a16|Upgrade review: fixes a vulnerability on the CISA known-exploited list
new-vulns|b60205|Upgrade review: introduces Critical/High vulnerabilities
immutable-change|b60205|Upgrade review: changes an immutable field; the sync fails until the object is recreated
values-drift|d93f0b|Upgrade review: an override sets a key the new chart no longer has
stale-patch|fbca04|Upgrade review: upstream moved but the patched image was not rebuilt
related-prs|c5def5|Upgrade review: other open PRs touch the same apps'

want=$(sort -u "$FILE" 2>/dev/null)
have=$(gh pr view "$PR" --json labels --jq '.labels[].name' 2>/dev/null)

while IFS='|' read -r name color desc; do
  if grep -qxF "$name" <<< "$want"; then
    grep -qxF "$name" <<< "$have" && continue
    gh label create "$name" --color "$color" --description "$desc" >/dev/null 2>&1 || true
    gh pr edit "$PR" --add-label "$name" >/dev/null && echo "added $name"
  elif grep -qxF "$name" <<< "$have"; then
    gh pr edit "$PR" --remove-label "$name" >/dev/null && echo "removed $name"
  fi
done <<< "$MANAGED"
exit 0
