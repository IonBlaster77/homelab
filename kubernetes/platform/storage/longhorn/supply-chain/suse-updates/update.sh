#!/bin/bash
# Update the packages with fixable findings (any severity), from SUSE's own
# repository only. The share manager image also has openSUSE Factory and
# devel:tools repositories configured: a plain update could mix those in.
set -euo pipefail
want="glibc krb5 libexpat1 libldb2 libpython3_6m1_0 python3-base samba-client-libs
libssh4 libssh-config shadow libsubid5 login_defs update-alternatives
libtalloc2 libtevent0 libopenssl3 openssl-3 libopenssl-3-fips-provider libzstd1
libpopt0 diffutils perl-base libgpg-error0 libselinux1 libsemanage2
libsemanage-conf ca-certificates-mozilla libpython3_11-1_0 python311-base
libavahi-client3 libavahi-common3 libsqlite3-0"
t=$(mktemp -d)

state() { # <before|after>
  rpm -qa --qf '%{NAME}.%{ARCH} %{VERSION}-%{RELEASE}\n' | sort > "$t/pkgs.$1"
  rpm -qa --qf '%{NAME}.%{ARCH} %{VENDOR}\n' | sort > "$t/vendor.$1"
  # Longhorn's and NFS-Ganesha's own files belong to no package
  { find /usr/local -type f; ls -d /longhorn-share-manager 2>/dev/null || true; } | sort | xargs -r -d '\n' sha256sum > "$t/own.$1"
  # Programs and libraries that can't find a library they need
  { find /usr/bin /usr/sbin /sbin /usr/local -type f -perm -u+x; find /usr/lib64 /usr/local -name '*.so*' -type f; } | sort -u |
    while read -r f; do ldd "$f" 2>/dev/null | sed -n "s#^\s*\(.*not found.*\)#$f: \1#p" || true; done > "$t/missing.$1"
  for c in "longhorn-manager --version" "/longhorn-share-manager --version" "longhorn --version" "longhorn-instance-manager --version" \
    "qemu-img --version" "mount.nfs -V" "mount.cifs -V" \
    "ganesha.nfsd -v" "mkfs.ext4 -V" "mkfs.xfs -V" "smartctl --version" "ip -V" "getent passwd root" "getent hosts localhost"; do
    command -v "${c%% *}" >/dev/null || continue
    echo "\$ $c"; { timeout 20 $c 2>&1 || echo "exit $?"; } | sed 's/^time="[^"]*"/time=.../'
  done > "$t/run.$1"
}

state before
zypper lr -u
repo=SLE_BCI
zypper lr -u "$repo" | grep -E "^URI +: https://[a-z-]+\.suse\.com/SUSE/Products/SLE-BCI/" ||
  { echo "$repo is not SUSE's own repository in this image" >&2; exit 1; }
have=$(for p in $want; do rpm -q "$p" >/dev/null && echo "$p" || true; done)
echo "repository: $repo; packages:" $have
zypper -n refresh "$repo"
rc=0; zypper -n update --no-recommends --repo "$repo" $have || rc=$?
case $rc in 0 | 102 | 103) ;; *) exit "$rc" ;; esac # 102/103: "restart needed", fine in an image
state after

echo "== package changes"; { diff "$t/pkgs.before" "$t/pkgs.after" || true; } | grep '^[<>]' || { echo "nothing was updated" >&2; exit 1; }
echo "== new config files left aside"; find /etc /usr/etc -name '*.rpmnew' -o -name '*.rpmsave' 2>/dev/null || true
for k in vendor own missing run; do
  diff "$t/$k.before" "$t/$k.after" || { echo "changed unexpectedly: $k" >&2; exit 1; }
done
echo "== unchanged: packages and vendors ($(wc -l < "$t/vendor.after")), own files ($(wc -l < "$t/own.after")), missing libraries ($(wc -l < "$t/missing.after")), program output:"
cat "$t/run.after"; grep -E 'longhorn' "$t/own.after"
zypper clean -a >/dev/null
rm -rf "$t" /var/log/zypper.log /var/log/zypp /var/cache/zypp
