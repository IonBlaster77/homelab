# The whole crawl4ai patch (crawl4ai.patch.yaml), from upstream's image.
#
# 1. PyJWT updated: the installed Python package with a fixable finding.
# 2. /tmp/project/sbom removed. crawl4ai's Dockerfile copies its source tree there
#    to pip-install it; the tree holds a stale CycloneDX SBOM (litellm 1.74, torch
#    2.7, ...) that Trivy reads as installed software. No code uses it.
#    /root/.cache too: a second copy of the browsers (Firefox and WebKit included)
#    that the app's own user can't read.
# 3. System packages it never uses removed: media libraries for Firefox and
#    WebKit (we run Chromium only, headless, which links none of them), the
#    virtual display, compilers and headers, and the curl program (only upstream's
#    own security tests call it). Their findings have no fix.
ARG BASE=registry.jupitertech.net/dockerhub/unclecode/crawl4ai:0.9.7@sha256:4164cb5aa9e5541c9ed1ddc68e76080c6faf1224e0f3594fca1aedaaacf7be8c
FROM ${BASE}
USER root
RUN set -eu; pip install --no-cache-dir --no-deps pyjwt==2.15.0; \
    test -f /tmp/project/sbom/sbom.cdx.json; rm -rf /tmp/project/sbom; \
    rm -rf /root/.cache; ls /home/appuser/.cache/ms-playwright
COPY trim.sh /trim.sh
RUN bash /trim.sh ffmpeg 'libav[cdfu][oei][dvlt]*' 'libsw*' 'libpostproc*' 'gstreamer1.0-*' 'libgstreamer*' 'libsoup*' 'libopenexr*' xvfb xserver-common curl build-essential 'gcc' 'gcc-12' dpkg-dev python3-dev && rm /trim.sh
RUN set -eu; cd /app; python3 -c "import crawl4ai, jwt, PIL, numpy, lxml.etree; print('crawl4ai', crawl4ai.__version__, '| PyJWT', jwt.__version__)"; \
    command -v redis-server git; \
    printf '<h1 id=a>x</h1><script>a.textContent="render"+"-ok"</script>' > /tmp/t.html; \
    for b in $(find /home/appuser/.cache/ms-playwright -type f \( -name chrome -o -name chrome-headless-shell \)); do \
      echo "== $b"; ! ldd "$b" | grep 'not found'; \
      setpriv --reuid 999 --regid 999 --clear-groups env HOME=/tmp/h "$b" --headless --no-sandbox --disable-gpu --disable-dev-shm-usage --user-data-dir=/tmp/h/p --dump-dom file:///tmp/t.html 2>/dev/null | grep render-ok; rm -rf /tmp/h; done; rm -f /tmp/t.html
USER appuser
