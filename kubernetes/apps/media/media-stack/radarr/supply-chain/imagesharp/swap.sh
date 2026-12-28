# swap.sh <app folder> <new dll>: files are rewritten in place, so owner and mode stay.
cd "$1"
echo "609a57965d0a7b5ccfb79d919ea7384e7ec86c03266b0390a19bd5f2104bc353  SixLabors.ImageSharp.dll" | sha256sum -c -
cat "$2" > SixLabors.ImageSharp.dll
f=$(grep -l 'SixLabors.ImageSharp/3\.1\.12' *.deps.json)
test "$(echo "$f" | wc -l)" = 6
# The package hash is only informational: emptied, as it belongs to 3.1.12.
sed -i -e '/"SixLabors.ImageSharp\/3\.1\.12": {/,/}/s/"sha512": "[^"]*"/"sha512": ""/' \
  -e '/[Ii]mage[Ss]harp/s/3\.1\.12/3.2.1/g' -e 's/"fileVersion": "3\.1\.12\.0"/"fileVersion": "3.2.1.0"/' $f
if grep -n '3\.1\.12' $f; then echo "3.1.12 left behind"; exit 1; fi
