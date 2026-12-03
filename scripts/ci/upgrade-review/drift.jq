# Input: our overrides (one object). Args: --slurpfile old, --slurpfile new
# (chart defaults), --arg label. Output (raw): first line is the number of
# overrides the new chart no longer has, then a markdown section.

def spaths: [paths | select(all(.[]; type == "string"))];
def leaves: [paths(type != "object") | select(all(.[]; type == "string"))];
def val($p): try getpath($p) catch null;
def short: tojson | if length > 80 then .[0:77] + "…" else . end;
def code: "`" + . + "`";

$old[0] as $o | $new[0] as $n | . as $ov
| ($o | spaths | map(tojson) | INDEX(.)) as $os
| ($n | spaths | map(tojson) | INDEX(.)) as $ns
| ($ov | leaves) as $ol
| [ $ol[] | select($os[tojson] != null and $ns[tojson] == null) | join(".") ] as $lost
| [ (($o | leaves) + ($n | leaves) | unique)[] as $p
    | select(($o | val($p)) != ($n | val($p)))
    | select(any($ol[]; . as $q | $p[0:($q | length)] == $q) | not)
    | {k: ($p | join(".")), o: ($o | val($p)), n: ($n | val($p))} ] as $chg
| ($lost | length),
  "**Values drift** (\($label))",
  ( if ($lost | length) > 0 then
      "- ⚠️ \($lost | length) of our overrides set keys the new chart no longer has, so they are ignored after the upgrade. Find where the setting moved:",
      ( $lost[] | "  - " + code )
    else
      "- ✅ All \($ol | length) of our overrides still exist in the new chart's defaults (or never did: free-form keys)."
    end ),
  ( if ($chg | length) > 0 then
      "- <details><summary>\($chg | length) default value\(if ($chg | length) == 1 then "" else "s" end) changed on keys we don't override</summary>",
      "",
      "  | key | old | new |",
      "  |---|---|---|",
      ( $chg[0:40][] | "  | \(.k | code) | \(.o | short | code) | \(.n | short | code) |" ),
      ( if ($chg | length) > 40 then "  | … \(($chg | length) - 40) more | | |" else empty end ),
      "  </details>"
    else
      "- No default values changed."
    end ),
  ""
