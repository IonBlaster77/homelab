# plan.sh <packages> <Sonarr's bin folder> <output>: collects the replacement
# files and the updated .deps.json / runtimeconfig files (scanners read those).
pkg=$1 old=$2 new=$3
RT=6.0.36
mkdir -p "$new" /tmp/x
for p in netcore aspnetcore imagesharp pkcs textjson; do unzip -q -o "$pkg/$p.zip" -d "/tmp/x/$p"; done
deps=$old/Sonarr.deps.json

# The runtime's files, as listed by Sonarr's manifest
for p in netcore:NETCore aspnetcore:AspNetCore; do
  n=0
  src=/tmp/x/${p%%:*}/runtimes/linux-musl-x64
  jq -r --arg k "runtimepack.Microsoft.${p#*:}.App.Runtime.linux-musl-x64/6.0.13" \
    '.targets[][$k] // empty | (.runtime // {}), (.native // {}) | keys[]' "$deps" > /tmp/list
  test -s /tmp/list
  while read -r f; do
    f=${f##*/}
    if [ -f "$src/lib/net6.0/$f" ]; then cp "$src/lib/net6.0/$f" "$new/$f"; else cp "$src/native/$f" "$new/$f"; fi
    n=$((n+1))
  done < /tmp/list
  echo "${p#*:}: $n files"
done
test ! -e "$new/System.Text.Encoding.CodePages.dll"

# Three libraries of Sonarr's own
for l in imagesharp:SixLabors.ImageSharp pkcs:System.Security.Cryptography.Pkcs textjson:System.Text.Json; do
  f=${l#*:}.dll
  test ! -e "$new/$f"
  cp "/tmp/x/${l%%:*}/lib/net6.0/$f" "$new/$f"
done

# File versions, from Microsoft's own lists
cat /tmp/x/netcore/data/RuntimeList.xml /tmp/x/aspnetcore/data/RuntimeList.xml | tr '>' '\n' \
  | sed -n 's/.*Path="[^"]*\/\([^"/]*\)".*AssemblyVersion="\([^"]*\)" FileVersion="\([^"]*\)".*/\1 \2 \3/p' \
  | jq -Rn '[inputs | split(" ") | {(.[0]): {a: .[1], f: .[2]}}] | add' > /tmp/versions.json
test "$(jq length /tmp/versions.json)" -gt 250

for d in "$old"/*.deps.json; do
  jq --arg rt "$RT" --slurpfile v /tmp/versions.json '
    {"SixLabors.ImageSharp": [["3.1.12"], "3.2.1"],
     "System.Security.Cryptography.Pkcs": [["8.0.1"], "8.0.2"],
     "System.Text.Json": [["6.0.9", "6.0.10"], "6.0.11"]} as $lib
    | def rename: . as $k | ($k | split("/")) as [$n, $ver]
        | if ($n | startswith("runtimepack.Microsoft.")) and $ver == "6.0.13" then "\($n)/\($rt)"
          elif $lib[$n] and ($lib[$n][0] | index($ver)) != null then "\($n)/\($lib[$n][1])" else $k end;
    def files: with_entries((.key | split("/")[-1]) as $f
        | if $v[0][$f] and .value.fileVersion then .value.fileVersion = $v[0][$f].f else . end);
    .targets |= map_values(with_entries(.key as $k
        | (if ($k | startswith("runtimepack.Microsoft.")) then
             (if .value.runtime then .value.runtime |= files else . end) else . end)
        | (if .value.dependencies then .value.dependencies |= with_entries(
             if (.key | startswith("runtimepack.Microsoft.")) and .value == "6.0.13" then .value = $rt
             elif $lib[.key] and (.value as $x | $lib[.key][0] | index($x)) != null then .value = $lib[.key][1] else . end) else . end)
        | .key |= rename))
    | .libraries |= with_entries((.key | rename) as $new
        | if $new != .key and .value.type == "package" then .value.sha512 = "" | .value.path |= sub("/[^/]*$"; "/" + ($new | split("/")[1])) 
            | (if .value.hashPath then .value.hashPath |= sub("[0-9]+\\.[0-9]+\\.[0-9]+\\.nupkg"; ($new | split("/")[1]) + ".nupkg") else . end)
          else . end
        | .key = $new)' "$d" > "$new/${d##*/}"
done
jq --arg rt "$RT" '.runtimeOptions.includedFrameworks |= map(.version = $rt)' "$old/Sonarr.runtimeconfig.json" > "$new/Sonarr.runtimeconfig.json"

# Nothing old left in any manifest
if grep -nE '6\.0\.13"|ImageSharp(/|": ")3\.1\.12|Pkcs(/|": ")8\.0\.1"|Text\.Json(/|": ")6\.0\.(9|10)"' "$new"/*.json; then echo "old version left behind"; exit 1; fi
echo "total: $(ls "$new" | wc -l) files"
