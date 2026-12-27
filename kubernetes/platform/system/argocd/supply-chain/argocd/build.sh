#!/bin/bash
# build.sh <program>: rebuild one of the Go programs in the Argo CD image.
# First as upstream built it, to prove these steps match (compared with the
# shipped program), then with the fixed Go and libraries. Results: /out/<program>.
set -euo pipefail
p=$1; new=/usr/local/go; export CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=
mkdir -p /out
clone() { git -c advice.detachedHead=false clone -q --branch "$2" ${4:-} "https://github.com/$1.git" "$3"; cd "$3"; test "$(git rev-parse HEAD)" = "$5"; }
bump() { for m in "$@"; do go get "$m"; done; go mod tidy; go mod verify; git diff --stat; }
same() {
  if [ "$(sha256sum < "$1")" = "$(sha256sum < "/up/$p")" ]; then echo "AS-IS $p: byte-identical to upstream's"
  else echo "AS-IS $p: DIFFERS from upstream's ($(stat -c %s "$1") and $(stat -c %s "/up/$p") bytes)"; [ -n "${ALLOW_DIFFERENT:-}" ]; fi
}
old() { export PATH=$1/bin:$PATH GOROOT=$1; go version; }
fixed() { export PATH=$new/bin:$PATH GOROOT=$new; go version; }

case $p in
helm)
  clone helm/helm v4.3.3 /src "" cd79a8946f4c14b5c153fe988f14d0b2fe32f11c
  l="-w -s -X helm.sh/helm/v4/internal/version.version=v4.3.3 -X helm.sh/helm/v4/internal/version.metadata= -X helm.sh/helm/v4/internal/version.gitCommit=cd79a8946f4c14b5c153fe988f14d0b2fe32f11c -X helm.sh/helm/v4/internal/version.gitTreeState=clean "
  b() { go build -trimpath -tags '' -ldflags "$l" -o "$1" ./cmd/helm; }
  old /go-old; b /tmp/helm; same /tmp/helm
  fixed; bump golang.org/x/net@v0.64.0; b /out/helm
  go test -count=1 ./pkg/action/... ./pkg/chart/... ./pkg/engine/... ./pkg/cmd/... 2>&1 | grep -vE 'no test files|^ok' | tail -30 ;;
kustomize)
  clone kubernetes-sigs/kustomize kustomize/v5.8.3 /home/runner/work/kustomize/kustomize "" 6e4452f7b136fb9a261afe60830867a875183a71
  l="-s -w        -X sigs.k8s.io/kustomize/api/provenance.version=v5.8.3        -X sigs.k8s.io/kustomize/api/provenance.gitCommit=6e4452f7b136fb9a261afe60830867a875183a71        -X sigs.k8s.io/kustomize/api/provenance.buildDate=2026-10-08T11:37:56Z"
  b() { go build -o "$1" -ldflags "$l" kustomize/main.go; }
  export GOMODCACHE=/home/runner/go/pkg/mod
  mkdir -p /opt/hostedtoolcache/go/1.27.1; mv /go-old /opt/hostedtoolcache/go/1.27.1/x64
  old /opt/hostedtoolcache/go/1.27.1/x64; b /tmp/kustomize; same /tmp/kustomize
  fixed; b /out/kustomize
  (cd api && go test -count=1 ./... 2>&1 | grep -vE 'no test files|^ok' | tail -30) ;;
git-lfs)
  apt-get -qq update; apt-get -qq install -y --no-install-recommends asciidoctor gettext >/dev/null
  clone git-lfs/git-lfs v3.8.1 /src "" a662a6dbfedf706cfa9fc7a5b7bcc7ba2e2c8a65
  b() { rm -f bin/git-lfs-linux-amd64; make bin/git-lfs-linux-amd64 >/dev/null; cp bin/git-lfs-linux-amd64 "$1"; }
  old /go-old; b /tmp/git-lfs; same /tmp/git-lfs
  fixed; bump golang.org/x/net@v0.64.0 golang.org/x/text@v0.41.0 golang.org/x/crypto@v0.55.0 github.com/klauspost/compress@v1.20.2; b /out/git-lfs ;;
argocd)
  clone argoproj/argo-cd v3.6.7 /go/src/github.com/argoproj/argo-cd "" 803c55c4f03d8800ec228b9c24dd302c23df2ec1
  rm -rf ui/dist/app; cp -r /ui ui/dist/app
  touch .upstream-builds-from-a-changed-tree
  b() { make argocd-all GIT_COMMIT=803c55c4f03d8800ec228b9c24dd302c23df2ec1 GIT_TREE_STATE=clean GIT_TAG=v3.6.7 BUILD_DATE=2026-12-15T17:16:43Z GOOS=linux GOARCH=amd64 2>&1 | tail -2; cp dist/argocd "$1"; }
  t() { go test -count=1 -timeout 15m ./cmpserver/... ./reposerver/... ./util/helm/... ./util/kustomize/... ./util/git/... ./util/argo/... > "$1" 2>&1 || true; grep -E '^(FAIL|---? FAIL)' "$1" | sed 's/ (.*//;s/\t[0-9.]*s$//' | sort -u > "$1.failed"; echo "tests: $(grep -c '^ok' "$1") packages pass, failing: $(grep -c . "$1.failed" || true)"; }
  fixed; b /tmp/argocd; same /tmp/argocd; t /tmp/asis
  bump golang.org/x/net@v0.64.0; b /out/argocd; t /tmp/new
  echo "failing only in the patched build:"; comm -13 /tmp/asis.failed /tmp/new.failed
  [ -z "$(comm -13 /tmp/asis.failed /tmp/new.failed)" ] ;;
esac
go version -m "/out/$p" | grep -E 'golang.org/x/(net|text|crypto)|klauspost/compress|: go' || true
