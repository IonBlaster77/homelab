#!/usr/bin/env bash
#
# SOPS files edited without sops. sops stores a fingerprint (the MAC) of every
# value in a file, plaintext ones included, and refuses to open the file when
# it doesn't match ("MAC mismatch"). Any edit by hand, sed or Renovate leaves
# the old MAC behind. This fails when a change alters a SOPS file's values but
# not its MAC.
#
# Why: Renovate's tracking PR for Talos 1.14.9 (#1210) changed the installer
# line in all of talos/*.yaml. It was merged by mistake on 2026-12-25 and none
# of the eight files could be opened until they were re-signed. Not advisory:
# the workflow's ENFORCE switch does not apply.
#
# Needs no key. The MAC is itself encrypted with a fresh nonce, so every save
# by sops changes it, and "values changed, MAC didn't" is always a bad edit.
# Comment-only and formatting changes pass: sops doesn't sign those.
#
# Not covered (both need the key): a file that was already broken before this
# change, and a MAC that changed but is still wrong.
#
# Fix: undo the edit, then make it through sops:
#   sops edit <file>        or   sops set <file> '["path"]["to"]' '"value"'
#
# Usage: sops-mac.sh <base-commit> [head-commit]   (default head: HEAD)
# Needs: bash, git, yq (mikefarah).

set -uo pipefail
BASE=${1:?usage: sops-mac.sh <base-commit> [head-commit]}
HEAD=${2:-HEAD}
for c in "$BASE" "$HEAD"; do
  git rev-parse -q --verify "$c^{commit}" >/dev/null || { echo "::error::sops-mac: no such commit: $c"; exit 2; }
done

macs()   { grep -E '^[[:space:]]*"?mac"?:[[:space:]]*"?ENC\[' <<<"$1"; }
values() { yq ea -p yaml -o json -I0 'del(.sops)' - <<<"$1"; }

changes=$(git diff --name-status -M --diff-filter=MRT "$BASE" "$HEAD") || exit 2
checked=0 failed=0
while IFS=$'\t' read -r _ old new; do
  [ -n "$old" ] || continue
  new=${new:-$old}
  b=$(git show "$BASE:$old" 2>/dev/null | tr -d '\0') || continue
  bm=$(macs "$b") || continue        # wasn't a SOPS file
  h=$(git show "$HEAD:$new" | tr -d '\0') || exit 2
  checked=$((checked + 1))
  if ! hm=$(macs "$h"); then
    # Decrypted on purpose is secret-scan's business; half-stripped is ours.
    if grep -q 'ENC\[AES256_GCM' <<<"$h"; then
      echo "::error file=$new::SOPS metadata was removed but encrypted values remain, so this file can't be opened."
      failed=$((failed + 1))
    fi
    continue
  fi
  [ "$bm" = "$hm" ] || continue      # saved by sops
  if ! bv=$(values "$b") || ! hv=$(values "$h"); then
    echo "::error file=$new::sops-mac: can't parse this SOPS file."
    failed=$((failed + 1)); continue
  fi
  if [ "$bv" != "$hv" ]; then
    echo "::error file=$new::Edited without sops: values changed but the SOPS MAC didn't, so sops will refuse to open it (MAC mismatch). Undo the edit and redo it with 'sops edit $new'."
    failed=$((failed + 1))
  fi
done <<<"$changes"

echo "SOPS files changed: $checked, edited without sops: $failed"
[ "$failed" -eq 0 ]
