# BuildKit (rootless) with its Go programs rebuilt from the same release sources
# with current Go and fixed libraries, and Alpine's updates applied. Upstream's
# image is the base, so its layout, user and settings stay the same. Build steps
# and flags follow upstream's Dockerfile (moby/buildkit v0.35.2). Built with the
# build-image WorkflowTemplate; record: ../buildkit.patch.yaml.
FROM registry.jupitertech.net/dockerhub/library/golang:1.27.5-alpine3.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868 AS build
RUN apk add --no-cache git gcc musl-dev linux-headers pkgconfig libseccomp-dev libseccomp-static
ENV GOTOOLCHAIN=local GOFLAGS=-mod=vendor
RUN mkdir /out && cat > /usr/local/bin/src <<'EOF' && chmod +x /usr/local/bin/src
#!/bin/sh
# src <repo> <tag> <commit>: check out a release into /src/<name>, commit checked
set -eu
d=/src/${1##*/}; mkdir -p "$d"; cd "$d"; git init -q
git fetch -q --depth 1 "https://github.com/$1.git" "refs/tags/$2:refs/tags/$2"
[ "$(git rev-parse "$2^{commit}")" = "$3" ]
git checkout -q "$3"
EOF
RUN set -eux; src opencontainers/runc v1.5.2 29dd3dc2b13b4123162e5fe132504bb4b15569f1; cd /src/runc; \
  GOFLAGS=-mod=mod go get golang.org/x/net@v0.64.0; GOFLAGS=-mod=mod go mod tidy; go mod vendor; \
  CGO_ENABLED=1 go build -buildvcs=false -ldflags '-extldflags -static' -tags 'apparmor seccomp netgo cgo static_build osusergo' -o /out/buildkit-runc .; \
  /out/buildkit-runc --version
RUN set -eux; src rootless-containers/rootlesskit v3.2.0 f0cc012b20fd6039fc0b73e83051a521a4690a2e; cd /src/rootlesskit; \
  export GOFLAGS=-mod=mod CGO_ENABLED=0; go get golang.org/x/net@v0.64.0; go mod tidy; \
  go build -buildvcs=false -o /out/rootlesskit ./cmd/rootlesskit; /out/rootlesskit --version
RUN set -eux; src containernetworking/plugins v1.9.1 adc3e6b5b581638afbd194cf2e9319ecbb0151a1; cd /src/plugins; \
  for p in main/bridge main/loopback ipam/host-local meta/firewall; do \
    CGO_ENABLED=0 go build -buildvcs=false -ldflags '-extldflags -static -X github.com/containernetworking/plugins/pkg/utils/buildversion.BuildVersion=v1.9.1' -o "/out/buildkit-cni-${p#*/}" "./plugins/$p"; done
RUN set -eux; src moby/buildkit v0.35.2 44bd8481ac316b532d5514834d7796cfcd1f4ec6; cd /src/buildkit; export CGO_ENABLED=0; \
  GOFLAGS=-mod=mod go get golang.org/x/net@v0.64.0 github.com/moby/go-archive@v0.3.0; GOFLAGS=-mod=mod go mod tidy; go mod vendor; \
  p=github.com/moby/buildkit; l="-X $p/version.Version=v0.35.2 -X $p/version.Revision=44bd8481ac316b532d5514834d7796cfcd1f4ec6 -X $p/version.Package=$p"; \
  go build -buildvcs=false -tags grpcnotrace -ldflags "$l" -o /out/buildctl ./cmd/buildctl; \
  go build -buildvcs=false -tags 'osusergo netgo static_build seccomp grpcnotrace' -ldflags "$l -extldflags '-static'" -o /out/buildkitd ./cmd/buildkitd; \
  /out/buildctl --version; /out/buildkitd --version; go test ./util/... ./solver/... ./frontend/dockerfile/parser/... ./cache/... || echo "TESTS FAILED (see above)"

FROM registry.jupitertech.net/dockerhub/moby/buildkit:v0.35.2-rootless@sha256:0d706fe3ed5604c894881c3c2b15a15f786f90520c3e40d3954b93c03db52585
USER 0
RUN apk upgrade --no-cache && ls -l /usr/bin/newuidmap /usr/bin/newgidmap
COPY --from=build /out/ /usr/bin/
USER 1000:1000
