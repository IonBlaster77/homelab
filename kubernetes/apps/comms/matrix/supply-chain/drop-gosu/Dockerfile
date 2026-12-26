# Drops gosu from the Synapse image (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# gosu is a small Go program that /start.py uses to step down from root. Its
# build (Go 1.24.4) carries ~30 fixable Critical/High findings. The ESS chart
# never runs /start.py: it runs "python3 -m synapse.app.homeserver" directly,
# as uid 10091, so nothing here calls gosu. An image without it only works
# started that way (or with a non-root user).
#
# pip goes too: nothing installs packages at run time, and its bundled
# libraries carry findings of their own.
#
# BASE: the copa result (patch-image, OS packages); upstream when built alone.
ARG BASE=registry.jupitertech.net/ghcr/element-hq/synapse:v1.167.1@sha256:7349ce7195d8154b9aa1ba683cbae695d94b8eae172819bd3b372b94f2eb0550
FROM ${BASE}
RUN set -eu; test -f /usr/sbin/gosu; rm /usr/sbin/gosu; \
    python3 -m pip uninstall -y --root-user-action=ignore pip; \
    python3 -c "import synapse.app.homeserver"
