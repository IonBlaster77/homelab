# SixLabors.ImageSharp 3.1.12 -> 3.2.1 (24 fixable C/H), docs/projects/image-patching.md.
# Upstream ships the unmodified NuGet file; this is the fixed release's, from the
# pinned package. Same assembly version (3.0.0.0), so nothing else changes. The
# .deps.json files record the version (that is what scanners read).
ARG BASE=registry.jupitertech.net/ghcr/linuxserver/radarr:7.1.2.11103-ls333@sha256:19c62708aa10459ab1a71261e0b3d4827f619a08a6b0d9b10deea854b587f25a
FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS lib
ADD --checksum=sha256:99ef3073ab60c5d53b1951bbae57579dd32656ead9fe79b0af622548a430be1a https://api.nuget.org/v3-flatcontainer/sixlabors.imagesharp/3.2.1/sixlabors.imagesharp.3.2.1.nupkg /i.zip
RUN mkdir /i && unzip -q /i.zip lib/net6.0/SixLabors.ImageSharp.dll -d /i

FROM ${BASE}
COPY --from=lib /i/lib/net6.0/SixLabors.ImageSharp.dll /tmp/i.dll
COPY swap.sh /tmp/swap.sh
RUN sh -eu /tmp/swap.sh /app/radarr/bin /tmp/i.dll && rm /tmp/swap.sh /tmp/i.dll
