# Last step of the crawl4ai patch (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# crawl4ai's Dockerfile copies its whole source tree to /tmp/project to
# pip-install it (a normal, non-editable install into site-packages; the server
# runs from /app). The tree includes sbom/sbom.cdx.json, a stale CycloneDX SBOM
# listing old dependency versions (litellm 1.74, torch 2.7, pillow 10.4, ...).
# Trivy reads it as installed software, so it accounted for nearly all of the
# image's "Python" findings although the installed packages are newer. Removing
# the file changes no code that runs.
#
# FROM: the patch-python result (PyJWT 2.15.0; upstream's OS packages are clean), pinned.
FROM registry.jupitertech.net/homelab/patched/crawl4ai:0.9.7-py.20261225@sha256:95e54888f56e46777ccff714df40e71046c759c17f49df19edfb0b895e93502e
USER root
RUN set -eu; test -f /tmp/project/sbom/sbom.cdx.json; rm -rf /tmp/project/sbom; \
    python3 -c "import crawl4ai, jwt; print('crawl4ai', crawl4ai.__version__, 'from', crawl4ai.__file__, '| PyJWT', jwt.__version__)"
USER appuser
