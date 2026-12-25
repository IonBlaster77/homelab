# Debian security updates for the Barman Cloud sidecar. copa can't patch this
# image (2026-12-26): it's distroless, and libc6 fails to configure in copa's
# tooling image. So download the same fixed packages (apt checks their
# signatures) and put their files over the upstream image, with the dpkg
# metadata scanners read. Everything else is upstream's.
FROM registry.jupitertech.net/ghcr/cloudnative-pg/plugin-barman-cloud-sidecar:v0.16.0@sha256:c669259e20ed1e11fad821f735c396c19d929985aa05b9544b13ecc8b5a386d0 AS upstream

FROM registry.jupitertech.net/dockerhub/library/debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS debs
WORKDIR /debs
# HTTPS mirrors: build pods may only reach port 443. trixie-slim has no CA
# bundle, so borrow upstream's.
COPY --from=upstream /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
RUN sed -i 's|http://|https://|' /etc/apt/sources.list.d/debian.sources
RUN printf '%s\n' 'APT::Update::Error-Mode "any";' 'Acquire::https::CaInfo "/etc/ssl/certs/ca-certificates.crt";' > /etc/apt/apt.conf.d/99strict && apt-get update -q
RUN apt-get download -q \
      libc-bin=2.41-12+deb13u6 \
      libc6=2.41-12+deb13u6 \
      libgssapi-krb5-2=1.21.3-5+deb13u2 \
      libk5crypto3=1.21.3-5+deb13u2 \
      libkrb5-3=1.21.3-5+deb13u2 \
      libkrb5support0=1.21.3-5+deb13u2 \
      libssl3t64=3.5.10-1~deb13u1 \
      libzstd1=1.5.7+dfsg-1+deb13u1
# Same layout as distroless: control and md5sums in status.d, no maintainer
# scripts. The upstream image has /bin, /lib and /lib64 as links into /usr,
# so fail if a package ships anything there.
RUN set -eu; s=/out/var/lib/dpkg/status.d; mkdir -p "$s" /ctl; \
    for d in *.deb; do \
      p=$(dpkg-deb -f "$d" Package); \
      dpkg-deb -x "$d" /out; \
      dpkg-deb -e "$d" "/ctl/$p"; \
      cp "/ctl/$p/control" "$s/$p"; cp "/ctl/$p/md5sums" "$s/$p.md5sums"; \
    done; \
    for d in bin lib lib64 sbin; do test ! -e "/out/$d"; done

FROM upstream
COPY --from=debs /out/ /
