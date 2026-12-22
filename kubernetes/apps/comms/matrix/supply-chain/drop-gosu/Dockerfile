# Drops gosu from the Synapse image (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# gosu is a small Go program that /start.py uses to step down from root. Its
# build (Go 1.24.4) carries ~30 fixable Critical/High findings. The ESS chart
# never runs /start.py: it runs "python3 -m synapse.app.homeserver" directly,
# as uid 10091, so nothing here calls gosu. An image without it only works
# started that way (or with a non-root user).
#
# FROM: the copa result (patch-image, OS packages), pinned by digest.
FROM registry.jupitertech.net/homelab/patched/synapse:v1.167.1-patched.20261222@sha256:c491c298783ba9a56cf2974e012c264e186a9f15da3b914854d21c2750536b34
RUN set -eu; test -f /usr/sbin/gosu; rm /usr/sbin/gosu; python3 -c "import synapse.app.homeserver"
