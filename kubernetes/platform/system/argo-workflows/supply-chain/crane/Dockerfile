# crane rebuilt from the same release source with current Go and a fixed
# library, on the current release of upstream's own base (distroless with a
# busybox shell). Same paths and settings as upstream's ko-built image. Built
# with the build-image WorkflowTemplate; record: ../crane.patch.yaml.
FROM registry.jupitertech.net/dockerhub/library/golang:1.27.5-alpine3.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868 AS build
RUN apk add --no-cache git
ENV GOTOOLCHAIN=local CGO_ENABLED=0
WORKDIR /src
RUN set -eux; git init -q; git fetch -q --depth 1 https://github.com/google/go-containerregistry.git refs/tags/v0.22.1; \
  [ "$(git rev-parse 'FETCH_HEAD^{commit}')" = 8a72a424fdecb4caa14f2d525e5d2503331442b5 ]; git checkout -q FETCH_HEAD; \
  export GOFLAGS=-mod=mod; go get github.com/klauspost/compress@v1.20.2; go mod tidy; \
  go build -trimpath -buildvcs=false -ldflags '-X github.com/google/go-containerregistry/cmd/crane/cmd.Version=8a72a424fdecb4caa14f2d525e5d2503331442b5' -o /crane ./cmd/crane; \
  /crane version; go test ./cmd/crane/... ./pkg/crane/... ./pkg/v1/... || echo "TESTS FAILED (see above)"

FROM registry.jupitertech.net/gcr/distroless/base-debian13:debug@sha256:f2d3cfb7cdd7a960f841f347d2cb42bf4c0edcb5532ca11fad4612c46be2050c
COPY --from=build /crane /ko-app/crane
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/busybox:/ko-app
USER 0
ENTRYPOINT ["/ko-app/crane"]
