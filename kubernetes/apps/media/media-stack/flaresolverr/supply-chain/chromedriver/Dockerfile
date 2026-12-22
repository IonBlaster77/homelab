# Second step of the FlareSolverr patch (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# copa updates the chromium, chromium-common and chromium-driver packages
# together, but FlareSolverr does not run the packaged driver: its Dockerfile
# moves /usr/bin/chromedriver to /app/chromedriver at build time. The updated
# package puts a new /usr/bin/chromedriver back and leaves the old copy in /app,
# and a driver whose major version differs from Chromium's refuses to start.
# This layer moves the new driver to where FlareSolverr looks for it.
#
# FROM: the patch-python result (itself on top of the copa result), pinned by digest.
FROM registry.jupitertech.net/homelab/patched/flaresolverr:v3.5.2-py.20261222@sha256:cbfa6ae4b7aeeff59be74a47e6cbdf435836ab1cb25b023f5dacd95a54a5c45c
USER root
RUN set -eu; \
    browser=$(chromium --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+'); \
    driver=$(/usr/bin/chromedriver --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+'); \
    echo "chromium $browser, packaged chromedriver $driver, old /app/chromedriver $(/app/chromedriver --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+')"; \
    [ "$browser" = "$driver" ]; \
    mv /usr/bin/chromedriver /app/chromedriver; \
    chown flaresolverr:flaresolverr /app/chromedriver; \
    /app/chromedriver --version
USER flaresolverr
