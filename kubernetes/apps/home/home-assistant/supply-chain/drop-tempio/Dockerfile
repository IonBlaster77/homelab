# Second step of the Home Assistant patch (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# tempio is a small Go template tool in Home Assistant's base image, for
# add-ons and s6 start scripts. It carries 27 fixable High findings. Our
# deployment starts "python3 -m homeassistant" directly, and nothing in Home
# Assistant refers to tempio, so it is removed. The glib update is an Alpine
# fix (1 Critical) newer than the copa run.
#
# FROM: the copa result (patch-image, OS packages), pinned by digest.
FROM registry.jupitertech.net/homelab/patched/home-assistant:2026.12.3-patched.20261221@sha256:8c4f7c87a7f053acf403af2ebf54a89ed3c113d2b5d5f57bbc682ea59a083bfd
RUN set -eu; test -f /usr/bin/tempio; rm /usr/bin/tempio; \
    apk upgrade --no-cache glib; apk info -v glib; \
    python3 -c "import homeassistant.const as c; print('homeassistant', c.__version__)"
