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
FROM registry.jupitertech.net/ghcr/music-assistant/server:2.11.2@sha256:07fb767987d2589d797416bd5616b72c6f7833776becfeb35bff03117c2effdb
USER root
RUN set -eu; test -f /usr/local/bin/go-librespot; rm /usr/local/bin/go-librespot
