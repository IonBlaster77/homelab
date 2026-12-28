# Phase 2 facts for one app's review result: vulnerabilities (image-scan.sh
# output in .vulns), migrations (migrations.sh output in .migrations) and the
# rollback cost. Input: one result object. Output: the object plus
#   vuln_fixed, vuln_fixed_kev, vuln_introduced, vuln_introduced_critical,
#   vuln_scanned, mig_changed, rollback ("migrations"|"data"|"clean"), md2.
# A scan with .shown_in set had its CVE tables printed under that app already
# (one image change can hit many apps, and the PR comment has a size limit).

def code: "`" + . + "`";
def img: sub("@sha256:(?<d>[0-9a-f]{12})[0-9a-f]+"; "@sha256:\(.d)…");
def pct: if . == null then "–" else (. * 1000 | round / 10 | tostring) + "%" end;
def c(x): if x == null then "?" else "\(x.critical)C/\(x.high)H" end;
def trunc: if length > 40 then .[0:39] + "…" else . end;
# One row per CVE, packages joined (a CVE often hits nodejs, nodejs-libs, ...).
def bycve: group_by(.id) | map(.[0] + {pkgs: (map(.pkg) | unique)})
           | sort_by([(if .kev then 0 else 1 end), (if .sev == "CRITICAL" then 0 else 1 end), -(.epss // 0)]);
def row: "| \(if .kev then "🔥 " else "" end)\(.id) | \(.pkgs | join(", ") | trunc) | \(.sev | ascii_downcase) | \(.installed | trunc) → \(if .fixed == "" then "no fix" else (.fixed | trunc) end) | \(.epss | pct) | \(if .kev then "yes" else "" end) |";
def table(n): bycve | "| CVE | packages | severity | version → fix | EPSS | KEV |", "|---|---|---|---|---|---|", (.[0:n][] | row),
              (if length > n then "| … \(length - n) more | | | | | |" else empty end);
def ncve: map(.id) | unique | length;

(.vulns // []) as $v
| (.migrations // {configured: false, checks: []}) as $mg
| ($v | map(.fixed[]) | unique_by([.id, .pkg])) as $fixed
| ($v | map(.introduced[]) | unique_by([.id, .pkg])) as $intro
| ($v | map(select(.shown_in == null) | .fixed[]) | unique_by([.id, .pkg])) as $tfixed
| ($v | map(select(.shown_in == null) | .introduced[]) | unique_by([.id, .pkg])) as $tintro
| ([$mg.checks[].paths[] | select(.changed == true)] | length > 0) as $migchg
| ([$mg.checks[].paths[]] | length > 0 and all(.changed == false)) as $migclean
| ((.image_pairs // []) | length == 0) as $noimg
| (if $migchg then "migrations" elif .stateful and ($migclean | not) and ($noimg | not) then "data" else "clean" end) as $rb
| . + {
    vuln_scanned: ($v | map(select(.old_counts != null or .new_counts != null)) | length),
    vuln_fixed: ($fixed | ncve),
    vuln_fixed_kev: ($fixed | map(select(.kev)) | ncve),
    vuln_introduced: ($intro | ncve),
    vuln_introduced_critical: ($intro | map(select(.sev == "CRITICAL")) | ncve),
    mig_changed: $migchg,
    rollback: $rb,
    md2: ([
      ( if ($v | length) > 0 then
          "**Vulnerabilities** (Critical/High CVEs, Trivy; 🔥 = on CISA's known-exploited list, EPSS = chance of exploitation in 30 days)",
          ( $v[] | "- \(if .old != "" then (.old | img | code) else "(none)" end) → \(if .new != "" then (.new | img | code) else "(removed)" end): \(c(.old_counts)) → \(c(.new_counts))\(if .old_counts and .new_counts then ", **\(.fixed | ncve) fixed**\(if (.fixed | map(select(.kev)) | ncve) > 0 then " (🔥 \(.fixed | map(select(.kev)) | ncve) known exploited)" else "" end), **\(.introduced | ncve) introduced**" else "" end)\(if .shown_in and ((.fixed + .introduced) | length > 0) then " (CVEs listed under \(.shown_in))" else "" end)\(if .note != "" then ". " + .note else "" end)\(if .error != "" then ". ⚠️ not scanned: " + .error else "" end)" ),
          "",
          ( if ($tintro | length) > 0 then
              "<details open><summary>⚠️ Introduced (\($tintro | ncve) CVEs)</summary>", "", ($tintro | table(20)), "</details>", ""
            else empty end ),
          ( if ($tfixed | length) > 0 then
              "<details><summary>Fixed (\($tfixed | ncve) CVEs)</summary>", "", ($tfixed | table(20)), "</details>", ""
            else empty end )
        else empty end ),
      ( if ($mg.checks | length) > 0 then
          "**Database migrations**",
          ( $mg.checks[] | . as $ck | .paths[]
            | "- \(.path | code) in [\($ck.source) \($ck.from)…\($ck.to)](\($ck.compare)): \(if .changed == true then "⚠️ **changed**\(if (.entries | length) > 0 then " (" + (.entries[0:8] | map(code) | join(", ")) + (if (.entries | length) > 8 then ", …" else "" end) + ")" else "" end)" elif .changed == false then "unchanged" else "could not check (" + .error + ")" end)" ),
          ""
        else empty end ),
      "**Rollback:** " + (
        if $rb == "migrations" then "⚠️ one-way. This upgrade changes database migrations, so a git revert alone can leave the database ahead of the old version. Take a backup before merging (CNPG `Backup`, Longhorn snapshot) and restore it to roll back."
        elif $rb == "data" then "git revert. The app keeps state (\(.state_kinds | join(", "))) and no migration check covers \(if $mg.configured then "the changed images" else "this app" end), so data written by the new version stays. To know for sure, list the image's upstream migrations under `risk.migrations` in the app's `upgrade.yaml`."
        elif $noimg then "git revert. No image changes, so no new version writes to the app's data."
        elif .stateful then "git revert. The app keeps state, but no migration changes were found between these versions."
        else "git revert. No persistent state in this app." end),
      ""
    ] | join("\n"))
  }
