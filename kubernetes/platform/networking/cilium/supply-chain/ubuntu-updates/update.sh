#!/bin/bash
# Update the packages with fixable findings, from Ubuntu's own archive only.
# Nothing is added or removed: --only-upgrade and --no-remove, and the checks below.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive LC_ALL=C
want="dpkg libc-bin libc-gconv-modules-extra libc6 libgssapi-krb5-2 libk5crypto3 libkrb5-3 libkrb5support0
login login.defs passwd perl-base rust-coreutils libtirpc3t64 libtirpc-common"
t=$(mktemp -d)

state() { # <before|after>
  dpkg-query -W -f '${Package}:${Architecture} ${Version} ${db:Status-Abbrev}\n' | sort > "$t/pkgs.$1"
  cut -d' ' -f1 "$t/pkgs.$1" > "$t/names.$1"
  # Files that belong to no package: Cilium's own programs, clang, bpftool, Envoy
  cat /var/lib/dpkg/info/*.list | sed -E 's#^/(bin|sbin|lib|lib64)/#/usr/\1/#' | sort -u > "$t/owned"
  { find /usr /opt /cni /home /var/lib/cilium -xdev -type f 2>/dev/null || true; } | sort | comm -23 - "$t/owned" |
    grep -vE '^/usr/(lib|share)/(locale|perl|mime|.*\.cache$)|/gconv-modules\.cache$' | tr '\n' '\0' | xargs -0r sha256sum > "$t/own.$1"
  find /etc/alternatives /usr/bin /usr/sbin /usr/lib -xdev -type l -printf '%p -> %l\n' | sort > "$t/links.$1"
  { find / -xdev -type f -perm /6000 -printf '%m %p\n' 2>/dev/null || true; } | sort > "$t/setuid.$1"
  # Programs and libraries that can't find a library they need
  { find /usr/bin /usr/sbin /usr/local /usr/lib /opt /cni -xdev -type f \( -perm -u+x -o -name '*.so*' \) 2>/dev/null || true; } | sort -u |
    while read -r f; do ldd "$f" 2>/dev/null | sed -n "s#^\s*\(.*not found.*\)#$f: \1#p" || true; done > "$t/missing.$1"
  # Never run iptables itself here: Cilium's iptables-wrapper picks nft or legacy
  # for the machine on its first run and rewrites the links, which would fix the
  # build machine's choice in the image. Run the programs behind it instead.
  for c in "cilium-agent --version" "cilium-dbg version --client" "cilium-health --version" "hubble version" "bpftool version" \
    "clang --version" "llc --version" "xtables-nft-multi iptables -V" "xtables-legacy-multi iptables -V" "ipset --version" "ip -V" "tc -V" \
    "cilium-envoy --version" "tini --version" "nsenter --version" "mount --version" "sh -c :" "getent passwd root" "getent hosts localhost"; do
    command -v "${c%% *}" >/dev/null || continue
    echo "\$ $c"; { timeout 20 $c 2>&1 || echo "exit $?"; } | sed -E 's/^time="[^"]*"/time=.../; s/^time=[^ ]+/time=.../'
  done > "$t/run.$1"
}

state before
grep -rhE '^(URIs:|deb )' /etc/apt/sources.list /etc/apt/sources.list.d/ 2>/dev/null | tee "$t/src"
[ -s "$t/src" ] && ! grep -vE '^(URIs:|deb( \[[^]]*\])?) +http://(archive|security)\.ubuntu\.com/ubuntu/?( |$)' "$t/src" ||
  { echo "a package source is not Ubuntu's own archive" >&2; exit 1; }
have=$(for p in $want; do dpkg-query -W -f '${db:Status-Status}' "$p" 2>/dev/null | grep -qx installed && echo "$p" || true; done)
echo "packages:" $have
apt-get update -qq
apt-get install -y -qq --only-upgrade --no-install-recommends --no-remove -o Dpkg::Options::=--force-confold $have
state after

echo "== package changes"; { diff "$t/pkgs.before" "$t/pkgs.after" || true; } | grep '^[<>]' || { echo "nothing was updated" >&2; exit 1; }
for k in names own links setuid missing run; do
  diff "$t/$k.before" "$t/$k.after" || { echo "changed unexpectedly: $k" >&2; exit 1; }
done
dpkg --audit
echo "== unchanged: packages ($(wc -l < "$t/names.after")), own files ($(wc -l < "$t/own.after")), links ($(wc -l < "$t/links.after")), missing libraries ($(wc -l < "$t/missing.after")), program output:"
cat "$t/run.after"; grep -E 'cilium|hubble|envoy' "$t/own.after" | head -20
rm -rf "$t" /var/lib/apt/lists/* /var/cache/apt/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache /var/cache/debconf/*-old /var/lib/dpkg/*-old
