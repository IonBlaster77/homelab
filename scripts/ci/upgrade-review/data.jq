# The review's facts as one hidden line in the PR comment, for Atlas' Updates
# page (services/atlas/src/collector/updates.ts reads it, so it never has to
# parse the text meant for people). Bump v when a field changes meaning.
#
# Input: one result object per line, slurped (upgrade-review.sh, results.json).
# Args: --slurpfile scans FILE     every image scan (scan.jsonl)
#       --rawfile stale FILE       patched images not rebuilt yet, as
#                                  file<TAB>version we run<TAB>new version
#       --rawfile builds FILE      our own images whose source changes, one per line
#       --rawfile related FILE     related-prs.sh output

def lines: split("\n") | map(select(. != ""));
def sum(f): map(f) | add // 0;
def cves(f): [ $scans[] | f[] ] | (map(.id) | unique | length);

{ v: 1,
  restarts: sum(.restarts),
  downtime: sum(.downtime),
  immutable: sum(.immutable),
  lost: sum(.lost),
  migrations: any(.[]; .mig_changed == true),
  data: any(.[]; .rollback == "data"),
  # null: nothing was scanned on both sides, so there is nothing to compare.
  vulns: (if any($scans[]; .old_counts != null and .new_counts != null)
          then {fixed: cves(.fixed), introduced: cves(.introduced), fixedKev: cves(.fixed | map(select(.kev)))}
          else null end),
  stale: ($stale | lines | map(split("\t") | {file: .[0], runs: .[1], upstream: .[2]})),
  builds: ($builds | lines),
  related: ($related | [scan("(?m)^- #([0-9]+) ") | .[0] | tonumber])
}
# "--" would end the HTML comment early, so it is written as an escape.
| "<!-- upgrade-review-data \(tojson | gsub("--"; "-\\u002d")) -->"
