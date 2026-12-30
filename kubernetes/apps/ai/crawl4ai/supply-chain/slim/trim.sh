#!/bin/bash
# trim.sh <package or pattern>...: remove packages this app never uses, and what
# only they needed. Their findings have no fix, so removing them is the only cure.
# Fails if any program or library left in the image then misses a library it had.
set -euo pipefail
missing() {
  { find /usr/bin /usr/sbin /usr/local/bin /opt /home /root/.cache -xdev -type f -perm -u+x 2>/dev/null || true
    find /usr/lib /usr/local/lib /opt /home -xdev -type f -name '*.so*' 2>/dev/null || true; } | sort -u |
    while read -r f; do ldd "$f" 2>/dev/null | sed -n "s#^\s*\(\S*\) => not found.*#$f: \1#p" || true; done | sort -u
}
missing > /tmp/missing.before; dpkg-query -W -f '${Package}\n' | sort > /tmp/pkgs.before
have=(); for p in "$@"; do
  mapfile -t m < <(dpkg-query -W -f '${db:Status-Status} ${Package}\n' "$p" 2>/dev/null | sed -n 's/^installed //p')
  have+=("${m[@]}")
done
[ ${#have[@]} -gt 0 ] || { echo "none of these is installed: $*" >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive
apt-get -y purge "${have[@]}" > /tmp/purge.log || { tail -20 /tmp/purge.log; exit 1; }
apt-get -y autoremove --purge >> /tmp/purge.log
dpkg --audit
dpkg-query -W -f '${Package}\n' | sort > /tmp/pkgs.after
echo "removed $(comm -23 /tmp/pkgs.before /tmp/pkgs.after | wc -l) packages:"; comm -23 /tmp/pkgs.before /tmp/pkgs.after | xargs
missing > /tmp/missing.after
# A file that is gone can't miss anything; a file that stays must not miss more
new=$(comm -13 /tmp/missing.before /tmp/missing.after)
[ -z "$new" ] || { echo "these now miss a library:"; echo "$new" | head -40; exit 1; }
echo "no program or library left misses anything new ($(wc -l < /tmp/missing.after) did before)"
rm -rf /tmp/missing.* /tmp/pkgs.* /tmp/purge.log /var/lib/apt/lists/* /var/cache/apt/*.bin /var/log/apt /var/log/dpkg.log
