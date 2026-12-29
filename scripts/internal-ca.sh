#!/usr/bin/env bash
# Make the homelab's internal root CA and the signing CA cert-manager uses.
# Runbook: docs/runbooks/internal-ca.md. Design: docs/projects/central-ca.md.
#
#   scripts/internal-ca.sh root                    # once: root key + certificate
#   scripts/internal-ca.sh signing                 # sign a signing CA, store it in the cluster
#   scripts/internal-ca.sh signing --replace       # same, replacing the current one
#   scripts/internal-ca.sh signing --out DIR       # write it to DIR instead (testing)
#
# Run it yourself in a terminal; don't have an agent run it. The root key is
# only written encrypted with your passphrase. Unencrypted keys exist only in
# memory (/dev/shm) and are removed on exit.
#
# CA_DIR (default ~/homelab-ca) holds root.key.enc and root.crt.
set -euo pipefail
umask 077

CA_DIR=${CA_DIR:-$HOME/homelab-ca}
CONTEXT=${CA_CONTEXT:-admin@homelab}
NS=cert-manager
SECRET=homelab-internal-ca
ROOT_DAYS=3650
SIGNING_DAYS=730

die() { echo "error: $*" >&2; exit 1; }
command -v openssl >/dev/null || die "openssl not found"
W=$(mktemp -d /dev/shm/internal-ca.XXXXXX)
trap 'rm -rf "$W"' EXIT

newkey() { openssl ecparam -name secp384r1 -genkey -noout -out "$1"; }

ask_pass() { # $1 = confirm; result in the environment for openssl only
  [ -n "${CA_PASS:-}" ] && { export CA_PASS; return; }
  local a b
  read -rsp "Root key passphrase: " a; echo
  if [ "${1:-}" = confirm ]; then
    [ ${#a} -ge 16 ] || die "use at least 16 characters"
    read -rsp "Again: " b; echo
    [ "$a" = "$b" ] || die "they don't match"
  fi
  export CA_PASS=$a
}

make_root() {
  if [ -e "$CA_DIR/root.key.enc" ] || [ -e "$CA_DIR/root.crt" ]; then die "$CA_DIR already has a root; not overwriting it"; fi
  ask_pass confirm
  mkdir -p "$CA_DIR"
  newkey "$W/root.key"
  openssl req -x509 -new -key "$W/root.key" -sha384 -days "$ROOT_DAYS" \
    -subj "/O=homelab/CN=Homelab Internal Root CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:1" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" -out "$W/root.crt"
  openssl pkcs8 -topk8 -v2 aes-256-cbc -iter 600000 -in "$W/root.key" -passout env:CA_PASS -out "$W/root.key.enc"
  openssl pkey -in "$W/root.key.enc" -passin env:CA_PASS -noout || die "can't read the encrypted key back"
  cp "$W/root.key.enc" "$W/root.crt" "$CA_DIR/"
  echo "Made $CA_DIR/root.key.enc and $CA_DIR/root.crt"
  openssl x509 -in "$CA_DIR/root.crt" -noout -subject -enddate -fingerprint -sha256
  echo
  echo "Now save root.key.enc, root.crt and the passphrase in Bitwarden, and keep"
  echo "one offline copy. Then run: $0 signing"
}

leaf() { # name subject usage [san]
  newkey "$W/$1.key"
  openssl req -new -key "$W/$1.key" -subj "$2" -out "$W/$1.csr"
  { echo "basicConstraints=CA:FALSE"; echo "extendedKeyUsage=$3"; [ -z "${4:-}" ] || echo "subjectAltName=$4"; } > "$W/$1.ext"
  openssl x509 -req -in "$W/$1.csr" -CA "$W/signing.crt" -CAkey "$W/signing.key" -CAcreateserial \
    -days 1 -sha384 -extfile "$W/$1.ext" -out "$W/$1.crt" 2>/dev/null
}
verifies() { # name purpose
  openssl verify -CAfile "$CA_DIR/root.crt" -untrusted "$W/signing.crt" -purpose "$2" "$W/$1.crt" >/dev/null 2>&1
}
want() { # accepted|refused description name purpose
  local got=refused; if verifies "$3" "$4"; then got=accepted; fi
  [ "$got" = "$1" ] || die "check failed: $2 was $got, expected $1. Nothing was stored"
  echo "  ok: $2 $got"
}

make_signing() {
  local replace="" out=""
  while [ $# -gt 0 ]; do case $1 in
    --replace) replace=1; shift ;;
    --out) [ -n "${2:-}" ] || die "--out needs a folder"; out=$2; shift 2 ;;
    *) die "unknown option $1" ;;
  esac; done
  if [ ! -r "$CA_DIR/root.key.enc" ] || [ ! -r "$CA_DIR/root.crt" ]; then die "no root in $CA_DIR (restore it from Bitwarden, or run: $0 root)"; fi
  if [ -z "$out" ]; then
    command -v kubectl >/dev/null || die "kubectl not found"
    kubectl --context "$CONTEXT" get namespace "$NS" >/dev/null || die "can't reach the cluster"
    local found
    found=$(kubectl --context "$CONTEXT" -n "$NS" get secret "$SECRET" --ignore-not-found -o name)
    [ -z "$found" ] || [ -n "$replace" ] || die "Secret $NS/$SECRET exists; use --replace (see the runbook first)"
  fi
  ask_pass

  newkey "$W/signing.key"
  openssl req -new -key "$W/signing.key" -subj "/O=homelab/CN=Homelab Internal Signing CA $(date +%Y-%m)" -out "$W/signing.csr"
  cat > "$W/signing.ext" <<'X'
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,digitalSignature,keyCertSign,cRLSign
extendedKeyUsage=serverAuth
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
nameConstraints=critical,@nc
[nc]
permitted;DNS.0=svc
permitted;DNS.1=svc.cluster.local
permitted;IP.0=10.77.20.0/255.255.255.0
permitted;IP.1=127.0.0.1/255.255.255.255
X
  openssl x509 -req -in "$W/signing.csr" -CA "$CA_DIR/root.crt" -CAkey "$CA_DIR/root.key.enc" -passin env:CA_PASS \
    -set_serial "0x$(openssl rand -hex 16)" -days "$SIGNING_DAYS" -sha384 -extfile "$W/signing.ext" -out "$W/signing.crt" \
    || die "signing failed (wrong passphrase?)"
  unset CA_PASS

  echo "Checking what the new signing CA can and can't do:"
  leaf good "/CN=db" serverAuth "DNS:db-rw.test.svc,DNS:db-rw.test.svc.cluster.local,IP:10.77.20.50"
  leaf public "/CN=public" serverAuth "DNS:www.example.com"
  leaf short "/CN=short" serverAuth "DNS:db-rw,DNS:db-rw.test.svc"
  leaf otherip "/CN=ip" serverAuth "IP:192.0.2.1"
  leaf login "/CN=streaming_replica" clientAuth
  want accepted "internal server certificate" good sslserver
  want refused "public name" public sslserver
  want refused "short name" short sslserver
  want refused "address outside the server VLAN" otherip sslserver
  want refused "login certificate" login sslclient

  # Signing CA first, then the root, so cert-manager puts the root in ca.crt.
  cat "$W/signing.crt" "$CA_DIR/root.crt" > "$W/tls.crt"
  if [ -n "$out" ]; then
    mkdir -p "$out"; cp "$W/tls.crt" "$out/tls.crt"; cp "$W/signing.key" "$out/tls.key"
    echo "Wrote $out/tls.crt and $out/tls.key"
  else
    # A server-side apply doesn't leave a copy of the key in an annotation.
    kubectl create secret tls "$SECRET" -n "$NS" --cert="$W/tls.crt" --key="$W/signing.key" --dry-run=client -o yaml |
      kubectl --context "$CONTEXT" apply --server-side --force-conflicts --field-manager=internal-ca -f -
  fi
  openssl x509 -in "$W/signing.crt" -noout -subject -enddate -fingerprint -sha256
}

case ${1:-} in
  root) make_root ;;
  signing) shift; make_signing "$@" ;;
  *) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
