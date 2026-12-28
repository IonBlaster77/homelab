# Compare one app's facts (facts.jq output) between base and PR.
# Args: --arg app NAME --slurpfile base FILE --slurpfile head FILE
# Output: {app, image_pairs, stateful, state_kinds, images, restarts, downtime, immutable, security_added,
#          security_removed, md}

def m(c): map(select(.c == c));
def kv(c): m(c) | map({(.k): .v}) | add // {};
def short(n): if length > n then (.[0:n] | join(", ")) + " and \(length - n) more" else join(", ") end;
def code: "`" + . + "`";
def img: sub("@sha256:(?<d>[0-9a-f]{12})[0-9a-f]+"; "@sha256:\(.d)…");

$base[0] as $b | $head[0] as $h

# images: changed, added and removed containers, grouped by old -> new
| ($b | kv("image")) as $bi | ($h | kv("image")) as $hi
| ( ( [ ($hi | keys[]) as $k | select($bi[$k] != $hi[$k]) | {from: $bi[$k], to: $hi[$k], k: ($k | split(" ")[0])} ]
  + [ ($bi | keys[]) as $k | select($hi | has($k) | not) | {from: $bi[$k], to: null, k: ($k | split(" ")[0])} ] )
  | group_by([.from, .to]) | map({from: .[0].from, to: .[0].to, where: (map(.k) | unique)})
  | map(select(.from != .to)) ) as $imgs

# workloads whose pod template changes, i.e. that restart
| ($b | kv("template")) as $bt
| [ $h | m("template")[] | select($bt[.k] != null and $bt[.k] != .v)
    # Downtime: Recreate; a single-replica Deployment that can't surge a new
    # pod first (maxSurge 0); a single-replica StatefulSet (pod replaced in
    # place); a CNPG database (connections drop when the primary moves).
    | (.info.maxSurge | tostring) as $surge
    | . + {down: ((.info.kind == "Deployment"
                   and (.info.strategy == "Recreate" or (.info.replicas <= 1 and ($surge == "0" or $surge == "0%"))))
                  or (.info.kind == "StatefulSet" and .info.replicas <= 1)
                  or .info.kind == "CNPG")} ] as $rs

# immutable fields that change
| ($b | kv("immutable")) as $bm
| [ $h | m("immutable")[] | select($bm[.k] != null and $bm[.k] != .v) | .k ] as $imm

# security facts added and removed
| ($b | m("security") | map("\(.k)\t\(.v)")) as $bs
| ($h | m("security") | map("\(.k)\t\(.v)")) as $hs
| (($hs - $bs) | unique) as $sadd | (($bs - $hs) | unique) as $srem
| ($b | map(.k | split(" ")[0]) | unique) as $bobj
| def secline: split("\t") as $x | "- \($x[0] | code): \($x[1])\(if ($bobj | any(. == $x[0])) then "" else " (new object)" end)";

{ app: $app,
  image_pairs: ($imgs | map({from, to})),
  stateful: (($h | m("state") | length) > 0),
  state_kinds: ($h | m("state") | map(.v) | unique),
  images: ($imgs | length),
  restarts: ($rs | length),
  downtime: ($rs | map(select(.down)) | length),
  immutable: ($imm | length),
  security_added: ($sadd | length),
  security_removed: ($srem | length),
  md: ([
    ( if ($imgs | length) > 0 then
        "**Images**",
        ( $imgs[] | "- \(if .from then (.from | img | code) else "(new container)" end) → \(if .to then (.to | img | code) else "(removed)" end) in \(.where | map(code) | short(3))" ),
        ""
      else empty end ),
    ( if ($rs | length) > 0 then
        "**Restarts**",
        ( $rs[] | if .info.kind == "CNPG" then
              "- \(.k | code) (database, \(.info.replicas) instance\(if .info.replicas == 1 then "" else "s" end)) ⚠️ \(if .info.replicas == 1 then "down while it restarts" elif .info.strategy == "switchover" then "restarts one instance at a time, then a short interruption at the switchover" else "restarts one instance at a time, then a short interruption while the primary restarts" end)"
            else "- \(.k | code) (\([.info.strategy, (if .info.replicas then "\(.info.replicas) replica\(if .info.replicas == 1 then "" else "s" end)" else null end)] | map(select(.)) | join(", ")))\(if .info.kind == "CronJob" then ": next run only" elif .down then " ⚠️ downtime while it restarts" else "" end)" end ),
        ""
      else empty end ),
    ( if ($imm | length) > 0 then
        "**⛔ Immutable fields change.** The API server rejects these in place, so the Argo CD sync fails until the object is deleted and recreated (for a StatefulSet: `kubectl delete --cascade=orphan`, then sync):",
        ( $imm[] | "- " + code ),
        ""
      else empty end ),
    ( if ($sadd | length) > 0 then
        "**🔐 Security facts added**",
        ( $sadd[0:25][] | secline ),
        ( if ($sadd | length) > 25 then "- … and \(($sadd | length) - 25) more (see the rendered diff)" else empty end ),
        ""
      else empty end ),
    ( if ($srem | length) > 0 then
        "<details><summary>Security facts removed (\($srem | length))</summary>", "",
        ( $srem[0:25][] | secline ),
        ( if ($srem | length) > 25 then "- … and \(($srem | length) - 25) more" else empty end ),
        "</details>", ""
      else empty end ),
    ( if ($imgs | length) + ($rs | length) + ($imm | length) + ($sadd | length) + ($srem | length) == 0 then
        "No image, restart, immutable-field or security changes; only other rendered fields (labels, annotations, config) change. See the diff below.", ""
      else empty end )
  ] | join("\n"))
}
