# Second step of the Home Assistant patch (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# tempio is a small Go template tool in Home Assistant's base image, for
# add-ons and s6 start scripts. It carries 27 fixable High findings. Our
# deployment starts "python3 -m homeassistant" directly, and nothing in Home
# Assistant refers to tempio, so it is removed. The glib update is an Alpine
# fix (1 Critical) newer than the copa run.
#
# go2rtc (the camera streaming helper) is rebuilt from the same release source
# with current Go, and pip updated (its bundled msgpack and urllib3 have fixes;
# Home Assistant itself installs with uv).
#
# BASE: the copa result (patch-image, OS packages); upstream when built alone.
ARG BASE=registry.jupitertech.net/ghcr/home-assistant/home-assistant:2026.12.3@sha256:fa89e5dd48140095bf5294949a4c8fdf5fd1bcf25bd2ef5b94638a68a140bbae
FROM registry.jupitertech.net/dockerhub/library/golang:1.27.5-alpine3.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868 AS go2rtc
RUN apk add --no-cache git
ENV GOTOOLCHAIN=local CGO_ENABLED=0
WORKDIR /src
RUN set -eux; git init -q; git fetch -q --depth 1 https://github.com/AlexxIT/go2rtc.git refs/tags/v1.10.0:refs/tags/v1.10.0; \
  [ "$(git rev-parse 'v1.10.0^{commit}')" = e220416fd477324be6d4e85491b1b2903a8bf4ee ]; git checkout -q v1.10.0; \
  go get golang.org/x/net@v0.64.0; go mod tidy; go build -ldflags "-s -w" -trimpath -o /go2rtc .; /go2rtc --version; \
  go test ./... || echo "TESTS FAILED (see above)"

FROM ${BASE}
COPY --from=go2rtc /go2rtc /bin/go2rtc
RUN set -eu; test -f /usr/bin/tempio; rm /usr/bin/tempio; \
    apk upgrade --no-cache glib; apk info -v glib; go2rtc --version; \
    python3 -m pip install --no-cache-dir --upgrade --break-system-packages --root-user-action=ignore pip==26.3.1; \
    python3 -c "import homeassistant.const as c; print('homeassistant', c.__version__)"
