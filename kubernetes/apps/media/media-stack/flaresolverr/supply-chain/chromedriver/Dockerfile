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
# FROM: the copa result (patch-image, OS packages), pinned by digest.
FROM registry.jupitertech.net/homelab/patched/flaresolverr:v3.5.2-os.20261221@sha256:033230d575c313174a749d753d0a4322546807e879dafb4ee9a46b52d33871a0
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
