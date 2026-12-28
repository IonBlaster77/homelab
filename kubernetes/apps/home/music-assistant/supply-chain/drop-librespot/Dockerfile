# Drops go-librespot from the Music Assistant image
# (docs/projects/image-patching.md). Built with the build-image
# WorkflowTemplate; not deployed on its own.
#
# go-librespot is the helper program for Spotify playback. It carries 49 of
# the image's 50 fixable Critical/High findings, and upstream still builds it
# with Go 1.25.5. No Spotify provider is set up here (checked in
# /data/settings.json, 2026-12-25), so nothing starts it. To use Spotify, go
# back to the upstream image first.
#
# FROM: upstream, pinned by digest.
ARG BASE=registry.jupitertech.net/ghcr/music-assistant/server:2.11.3@sha256:76c2bbd2aad8557a600a68861ab917f5cbe181daf041500a77a3e6481628744c
FROM ${BASE}
USER root
RUN set -eu; test -f /usr/local/bin/go-librespot; rm /usr/local/bin/go-librespot
