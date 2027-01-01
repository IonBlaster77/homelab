#!/usr/bin/env bash
#
# Would Kyverno refuse any of this? Runs the repo's own Kyverno policies
# against every rendered app (from render-apps.sh), before the merge instead of
# at the Argo CD sync. Also runs the policies' own tests (every kyverno-test.yaml
# under kubernetes/), so an edit that stops a rule refusing what it should, or
# makes it refuse something good, fails too.
#
# Nothing about the policies is listed here. It all comes from the rendered
# Kyverno app, so a PR that adds a policy, an exception, or switches a policy
# from Audit to Deny is checked with that change in place:
#   policies         every ValidatingPolicy (ours and the PSS chart's)
#   what blocks      validationActions: Deny fails this check, Audit is listed
#   exceptions       every PolicyException
#   skipped          the webhook namespaceSelector in Kyverno's ConfigMap
#   namespaces
#   CLI version      the admission controller's image tag
#   tests            every kyverno-test.yaml, found by name, and every
#                    rendered-test.yaml: same results list, but run with
#                    `kyverno apply` on the rendered policies and CRDs. For what
#                    `kyverno test` can't do: custom kinds and the chart's rules
#
# Fails (exit 1) on a Deny violation, a failed policy test, and whenever it
# can't be sure: an app that didn't render, a policy that doesn't compile, a
# policy kind or namespace selector it doesn't know. The CLI ignores what it
# can't use, so those are checked here.
#
# Not covered: policies that look things up in the live cluster (resource.List
# or Get, today MS-10) or match a custom kind whose CRD no app renders (both are
# named in the report), and objects that aren't in Git (pods made by operators
# or by hand). Kyverno in the cluster still checks all of these.
#
# Usage: kyverno-policies.sh <rendered-dir> [report.md] [repo-root]
#   KYVERNO=<path>  use this CLI instead of downloading the matching one
# Needs: bash, git, curl, jq, yq (mikefarah).

set -uo pipefail
DIR=${1:?usage: kyverno-policies.sh <rendered-dir> [report.md] [repo-root]}
REPORT=${2:-/dev/null}
ROOT=${3:-.}
W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT

die() {
  echo "::error title=Kyverno policies::$1"
  printf '### Kyverno policies\n\n❌ The check could not run: %s\n\n' "$1" > "$REPORT"
  exit 1
}
# JSON is valid YAML, but the CLI only reads files named .yaml.
to_yaml() { sed 's/^/---\n/'; }

[ -s "$DIR/_errors.txt" ] && die "some apps did not render: $(cut -c1-300 "$DIR/_errors.txt" | tr '\n' ' ')"

# --- Every object, one per line, with its app and the namespace Argo CD would
# put it in (a namespaced object without one gets the app's).
while IFS= read -r f; do
  yq -o=json -I=0 'select(.kind == "Application") | {"app": .metadata.name, "ns": (.spec.destination.namespace // "default")}' "$ROOT/$f" \
    || die "cannot read $f"
done < <(git -C "$ROOT" ls-files 'kubernetes/*app.yaml') > "$W/apps.jsonl"
[ -s "$W/apps.jsonl" ] || die "no Argo CD apps found"

while IFS=$'\t' read -r app ns; do
  f="$DIR/$app.yaml"
  [ -s "$f" ] || die "$app was not rendered"
  yq -o=json -I=0 '.' "$f" > "$W/docs.jsonl" 2> "$W/err" || die "cannot read the rendered $app: $(head -c 300 "$W/err")"
  jq -c --arg app "$app" --arg ns "$ns" '
    select(. != null and . != {})
    | if (.kind // "" | endswith("List")) and (.items | type) == "array" then .items[] else . end
    # Helm test and rollback hooks: Argo CD never applies them.
    | select((.metadata.annotations["helm.sh/hook"] // "" | split(",") | map(gsub(" "; ""))) as $h
             | ($h | length) == 0 or any($h[]; test("^(test|.*-rollback)") | not))
    | if .kind == null then error("object without a kind") else {app: $app, appns: $ns, o: .} end' \
    "$W/docs.jsonl" >> "$W/raw.jsonl" 2> "$W/err" || die "cannot read the rendered $app: $(head -c 300 "$W/err")"
done < <(jq -r '[.app, .ns] | @tsv' "$W/apps.jsonl")

# A kind not known to be namespaced is left alone, which means it is checked.
jq -c -n '
  [inputs] as $all
  | (["Pod","Deployment","StatefulSet","DaemonSet","ReplicaSet","Job","CronJob","Service","ConfigMap","Secret",
      "ServiceAccount","Role","RoleBinding","PersistentVolumeClaim","Ingress","NetworkPolicy",
      "PodDisruptionBudget","HorizontalPodAutoscaler","ResourceQuota","LimitRange"]
     + [$all[].o | select(.kind == "CustomResourceDefinition" and .spec.scope == "Namespaced") | .spec.names.kind]) as $namespaced
  | $all[]
  | if .o.metadata.namespace == null and (.o.kind | IN($namespaced[])) then .o.metadata.namespace = .appns else . end' \
  "$W/raw.jsonl" > "$W/all.jsonl" || die "cannot process the rendered objects"

# --- What the Kyverno app says.
jq -c '.o | select(.apiVersion | test("(^|\\.)kyverno\\.io/"))' "$W/all.jsonl" > "$W/kyverno.jsonl"
unknown=$(jq -r '.kind | select(IN("ValidatingPolicy", "NamespacedValidatingPolicy", "PolicyException") | not)' "$W/kyverno.jsonl" | sort -u | paste -sd' ')
[ -z "$unknown" ] || die "this script doesn't know how to check: $unknown"
jq -c 'select(.kind != "PolicyException")' "$W/kyverno.jsonl" > "$W/policies.jsonl"
jq -c 'select(.kind == "PolicyException")' "$W/kyverno.jsonl" > "$W/exceptions.jsonl"
[ -s "$W/policies.jsonl" ] || die "no Kyverno policies found in the rendered apps"

# The CLI silently passes over custom kinds (a Gateway, a Certificate) unless
# it has their CRD, so give it the rendered ones the policies ask for.
jq -c -n --slurpfile pol "$W/policies.jsonl" '
  ([$pol[].spec.matchConstraints.resourceRules[]? | .apiGroups[] as $g | .resources[] | "\(split("/")[0]).\($g)"] | unique) as $want
  | inputs.o | select(.kind == "CustomResourceDefinition" and (.metadata.name | IN($want[])))' "$W/all.jsonl" > "$W/crds.jsonl"
# Policies the CLI can't check: live lookups, or a kind it doesn't know.
jq -r --slurpfile crd "$W/crds.jsonl" '
  ["", "apps", "batch", "autoscaling", "policy", "networking.k8s.io", "rbac.authorization.k8s.io", "storage.k8s.io",
   "scheduling.k8s.io", "admissionregistration.k8s.io", "apiextensions.k8s.io", "*"] as $builtin
  | ((if [.spec | .. | strings | select(test("\\bresource\\.(List|Get)\\("))] | length > 0 then "looks things up in the live cluster" else empty end),
     ([.spec.matchConstraints.resourceRules[]? | .apiGroups[] as $g | .resources[] | "\(split("/")[0]).\($g)"
      | select(($g | IN($builtin[]) | not) and (IN($crd[].metadata.name) | not))] | unique
     | if length > 0 then "no CRD in the rendered apps for \(join(", "))" else empty end)) as $why
  | "\(.metadata.name)\t\($why)"' "$W/policies.jsonl" | sort > "$W/unchecked.tsv" || die "cannot read the policies"
jq -c --rawfile no <(cut -f1 "$W/unchecked.tsv") 'select(.metadata.name | IN($no | split("\n")[]) | not)' "$W/policies.jsonl" > "$W/run.jsonl"

jq -c '.o | select(.kind == "ConfigMap" and .metadata.labels["app.kubernetes.io/part-of"] == "kyverno") | .data.webhooks // empty | fromjson' \
  "$W/all.jsonl" > "$W/webhooks.json"
[ "$(wc -l < "$W/webhooks.json")" -eq 1 ] || die "Kyverno's webhook settings were not found in its ConfigMap"
jq -e '(keys - ["namespaceSelector"] == []) and ((.namespaceSelector.matchLabels // {}) == {})
       and all(.namespaceSelector.matchExpressions[]?; .key == "kubernetes.io/metadata.name" and .operator == "NotIn")' \
  "$W/webhooks.json" > /dev/null || die "Kyverno's webhook settings have changed in a way this script doesn't know"
skip=$(jq -c '[.namespaceSelector.matchExpressions[]?.values[]] | unique' "$W/webhooks.json")

version=$(jq -r '.o | select(.kind == "Deployment" and .metadata.labels["app.kubernetes.io/component"] == "admission-controller"
                             and .metadata.labels["app.kubernetes.io/part-of"] == "kyverno")
                 | .spec.template.spec.containers[].image | capture("/kyverno:(?<v>v[0-9]+\\.[0-9]+\\.[0-9]+)").v' "$W/all.jsonl" | sort -u)
[[ $version =~ ^v[0-9.]+$ ]] || die "Kyverno's version was not found in its image tag"

# --- The matching CLI.
if [ -z "${KYVERNO:-}" ]; then
  tgz="kyverno-cli_${version}_linux_x86_64.tar.gz"
  url="https://github.com/kyverno/kyverno/releases/download/$version"
  for f in "$tgz" checksums.txt; do
    curl -sSfL --retry 3 -o "$W/$f" "$url/$f" || die "cannot download $f for Kyverno $version"
  done
  (cd "$W" && grep -F "  $tgz" checksums.txt | sha256sum -c --status) || die "the Kyverno CLI $version failed its checksum"
  tar xzf "$W/$tgz" -C "$W" kyverno || die "cannot unpack the Kyverno CLI $version"
  KYVERNO="$W/kyverno"
fi

# --- The policies' own tests: do they still refuse the bad fixtures and accept
# the good ones? The CLI quietly drops an expected result whose fixture doesn't
# exist, so the number it ran has to match the number written down.
find "$ROOT/kubernetes" -name kyverno-test.yaml -print0 | xargs -0r yq -o=json -I=0 '.' > "$W/tests.jsonl" 2> "$W/err" \
  || die "cannot read the policy tests: $(head -c 300 "$W/err")"
want=$(jq -s '[.[].results[]? | .resources | length] | add // 0' "$W/tests.jsonl") || die "cannot count the policy tests"
tests_ok=true
: > "$W/tests.bad"
"$KYVERNO" test "$ROOT/kubernetes" --require-tests --fail-only --remove-color -o json > "$W/tests.out" 2> "$W/tests.err" || tests_ok=false
ran=$(sed -n 's/^Test Summary: [0-9]* out of \([0-9]*\) tests failed$/\1/p' "$W/tests.out")
# The JSON lists sit between progress lines; only failures are in them.
sed -n '/^\[$/,/^\]$/p' "$W/tests.out" | jq -r '.[] | "`\(.POLICY)`, fixture `\(.RESOURCE)`: \(.REASON)"' > "$W/tests.bad" 2> /dev/null
if $tests_ok && [ "$ran" != "$want" ]; then
  tests_ok=false
  echo "$want results are expected but only ${ran:-0} were checked: a kyverno-test.yaml names a fixture or kind that isn't in its resources" > "$W/tests.bad"
elif ! $tests_ok && [ ! -s "$W/tests.bad" ]; then
  # It stopped before running them (a missing policy file, broken YAML).
  { cat "$W/tests.err"; sed -n '/^Test errors:/,$p' "$W/tests.out"; } | tr '\n' ' ' | tr -s ' ' | cut -c1-500 > "$W/tests.bad"
fi

# The same for rendered-test.yaml, against the policies and CRDs as rendered.
find "$ROOT/kubernetes" -name rendered-test.yaml | sort > "$W/rtests"
crdargs=()
if [ -s "$W/crds.jsonl" ]; then
  to_yaml < "$W/crds.jsonl" > "$W/crds.yaml"
  crdargs=(--crd-paths "$W/crds.yaml")
fi
while IFS= read -r t; do
  d=$(dirname "$t")
  yq -o=json -I=0 '.' "$t" > "$W/rt.json" 2> "$W/err" || die "cannot read $t: $(head -c 300 "$W/err")"
  jq -e '(.resources | length) > 0 and (.results | length) > 0 and all(.results[]; .policy and .kind and (.resources | length) > 0 and (.result | IN("pass", "fail")))' \
    "$W/rt.json" > /dev/null || die "$t needs resources and results (policy, kind, resources, result: pass or fail)"
  cat "$W/rt.json" >> "$W/tests.jsonl"
  jq -c --slurpfile t "$W/rt.json" 'select(.metadata.name | IN($t[0].results[].policy))' "$W/run.jsonl" | to_yaml > "$W/rt-policies.yaml"
  res=()
  while IFS= read -r f; do res+=(--resource "$d/$f"); done < <(jq -r '.resources[]' "$W/rt.json")
  "$KYVERNO" apply "$W/rt-policies.yaml" "${res[@]}" "${crdargs[@]}" --policy-report --output-format json > "$W/rt-out.json" 2> "$W/rt.err"
  jq -e '(.results | length) > 0' "$W/rt-out.json" > /dev/null 2>&1 \
    || die "the Kyverno CLI gave no result for $t: $(tr '\n' ' ' < "$W/rt.err" | cut -c1-400)"
  # Anything without a result is a failure too: a misspelt fixture, a policy
  # that is gone, or one that no longer looks at that kind.
  jq -r -n --slurpfile t "$W/rt.json" --slurpfile out "$W/rt-out.json" '
    $t[0].results[] | . as $e | .resources[] as $name
    | ([$out[0].results[] | select(.policy == $e.policy and .resources[0].kind == $e.kind
          and ([.resources[0].namespace // empty, .resources[0].name] | join("/")) == $name) | .result] | unique | join("+")) as $got
    | select($got != $e.result)
    | "`\($e.policy)`, fixture `\($e.kind)/\($name)`: Want \($e.result), got \(if $got == "" then "no result" else $got end)"' > "$W/rt.bad" \
    || die "cannot read the Kyverno CLI's result for $t"
  [ -s "$W/rt.bad" ] && { tests_ok=false; cat "$W/rt.bad" >> "$W/tests.bad"; }
done < "$W/rtests"
want=$(jq -s '[.[].results[]? | .resources | length] | add // 0' "$W/tests.jsonl") || die "cannot count the policy tests"
# Blocking policies without both a passing and a failing fixture.
jq -r --slurpfile t "$W/tests.jsonl" '
  .metadata.name as $n
  | select((.spec.validationActions // ["Deny"]) | index("Deny"))
  | select([$t[].results[]? | select(.policy == $n) | .result] | (index("pass") and index("fail")) | not) | $n' \
  "$W/policies.jsonl" > "$W/untested"

# --- Run it on everything the webhook would see.
jq -c --argjson skip "$skip" '
  (if .o.kind == "Namespace" then .o.metadata.name else .o.metadata.namespace end) as $ns
  | select($ns == null or ($ns | IN($skip[]) | not))' "$W/all.jsonl" > "$W/checked.jsonl"
jq -c '.o' "$W/checked.jsonl" | to_yaml > "$W/resources.yaml"
to_yaml < "$W/run.jsonl" > "$W/policies.yaml"
extra=()
if [ -s "$W/exceptions.jsonl" ]; then
  to_yaml < "$W/exceptions.jsonl" > "$W/exceptions.yaml"
  extra+=(--exceptions "$W/exceptions.yaml")
fi
# Exits 1 for violations too, so what counts is whether it wrote a report.
"$KYVERNO" apply "$W/policies.yaml" --resource "$W/resources.yaml" "${extra[@]}" "${crdargs[@]}" \
  --policy-report --output-format json > "$W/out.json" 2> "$W/err"
jq -e '(.results | length) > 0' "$W/out.json" > /dev/null 2>&1 \
  || die "the Kyverno CLI gave no result: $(tr '\n' ' ' < "$W/err" | cut -c1-500)"

# --- Sort the failures into blocking and report-only.
jq -c -n --slurpfile pol "$W/policies.jsonl" --slurpfile all "$W/checked.jsonl" --slurpfile out "$W/out.json" '
  ($pol | map({(.metadata.name): ((.spec.validationActions // ["Deny"]) | index("Deny") != null)}) | add) as $deny
  | ($all | map({([.o.kind, .o.metadata.namespace // "", .o.metadata.name] | join("/")): .app}) | add) as $app
  | $out[0].results[] | select(.result | IN("pass", "skip") | not)
  | . as $r | (.resources[0] // {}) as $o
  | {policy: $r.policy, deny: ($deny[$r.policy] != false), result: $r.result,
     object: ([$o.kind, $o.namespace // "", $o.name] | join("/") | sub("//"; "/")),
     app: ($app[[$o.kind, $o.namespace // "", $o.name] | join("/")] // "?"),
     message: (($r.message // "") | gsub("\\s+"; " ") | .[0:400])}' > "$W/bad.jsonl" || die "cannot read the Kyverno CLI's report"

total=$(wc -l < "$W/policies.jsonl")
denies=$(jq -s 'map(select((.spec.validationActions // ["Deny"]) | index("Deny"))) | length' "$W/policies.jsonl")
blocked=$(jq -s 'map(select(.deny)) | length' "$W/bad.jsonl")
audited=$(jq -s 'map(select(.deny | not)) | length' "$W/bad.jsonl")

$tests_ok || sed 's/^/::error title=Kyverno policy test failed::/' "$W/tests.bad"
jq -r 'select(.deny) | "::error title=Kyverno would refuse this (\(.policy))::\(.app): \(.object): \(.message)"' "$W/bad.jsonl"
{
  echo "### Kyverno policies"
  echo
  if [ "$blocked" -gt 0 ]; then
    echo "❌ Kyverno would refuse these ($blocked problem(s)), so Argo CD could not sync them:"
    echo
    jq -r 'select(.deny) | "- **\(.app)**, `\(.object)`: \(.message) (`\(.policy)`)"' "$W/bad.jsonl" | head -40
    [ "$blocked" -gt 40 ] && echo "- … and $((blocked - 40)) more, in the job log"
    echo
    echo "Fix the manifest, or add an exception in \`kubernetes/platform/security/kyverno/exceptions/\`."
  else
    echo "✅ Nothing breaks the $denies blocking policies ($(wc -l < "$W/checked.jsonl") objects checked)."
  fi
  echo
  if $tests_ok; then
    echo "✅ All $want policy tests pass."
  else
    echo "❌ The policy tests failed, so a rule no longer does what its tests say:"
    echo
    sed 's/^/- /' "$W/tests.bad" | head -40
    echo
    echo "Fix the policy, or its \`kyverno-test.yaml\` if the change is intended."
  fi
  if [ -s "$W/untested" ]; then
    echo
    echo "Blocking policies without both a passing and a failing test: $(sed 's/.*/`&`/' "$W/untested" | paste -sd' ')"
  fi
  if [ "$audited" -gt 0 ]; then
    echo
    echo "<details><summary>Report-only policies: $audited finding(s), these don't fail the check</summary>"
    echo
    jq -r 'select(.deny | not) | "- \(.app), `\(.object)`: `\(.policy)`"' "$W/bad.jsonl" | sort | head -40
    [ "$audited" -gt 40 ] && echo "- … and $((audited - 40)) more"
    echo
    echo "</details>"
  fi
  if [ -s "$W/unchecked.tsv" ]; then
    echo
    echo "Not checked here, only in the cluster:"
    echo
    awk -F'\t' '{ printf "- `%s`: %s\n", $1, $2 }' "$W/unchecked.tsv"
  fi
  echo
} > "$W/report.md"
cat "$W/report.md" > "$REPORT"
cat "$W/report.md"
echo "Kyverno $version: $total policies ($denies blocking), $(wc -l < "$W/exceptions.jsonl") exceptions, $blocked blocked, $audited report-only, $want tests ($($tests_ok && echo passed || echo FAILED))"
[ "$blocked" -eq 0 ] && $tests_ok
