# Playwright with the MCP server and its browser built in, and without npm.
# npm was only there to download both at every pod start; its bundled tar 7 has
# 21 High findings fixed only in tar 8, whose new API npm can't use.
# Keep the version here the same as mcpVersion in playwright.patch.yaml.
ARG BASE=registry.jupitertech.net/mcr/playwright:v1.66.1-jammy@sha256:5998689d6e9096a1dcf8340e960a35fe4369b933bc0746d0e1ec83348e084673
FROM ${BASE}
USER root
# Ubuntu's libtirpc update (USN-9941-1), which Trivy doesn't report yet
RUN set -eu; apt-get update -qq; apt-get install -y -qq --only-upgrade --no-install-recommends --no-remove libtirpc3 libtirpc-common; \
    dpkg-query -W libtirpc3 libtirpc-common; rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log
RUN set -eu; export PLAYWRIGHT_BROWSERS_PATH=/opt/pw-cache; \
    npm install -g --no-audit --no-fund --prefix /opt/pw-mcp @playwright/mcp@0.0.88; \
    npm ls -g --prefix /opt/pw-mcp --all; \
    /opt/pw-mcp/bin/playwright-mcp install-browser chrome-for-testing; \
    ls /opt/pw-cache; chmod -R a+rX /opt/pw-mcp /opt/pw-cache; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm /root/.cache /tmp/*; \
    ls /usr/local/lib/node_modules /usr/local/bin; /opt/pw-mcp/bin/playwright-mcp --version

# Upstream's image carries what Firefox and WebKit need too (ffmpeg, GStreamer,
# libsoup, a virtual display). We only run the Chromium above, headless, and it
# links none of them; they were 355 of 424 Critical/High findings without a fix.
COPY trim.sh /trim.sh
RUN bash /trim.sh ffmpeg 'libav[cdfu][oei][dvlt]*' 'libsw*' 'libpostproc*' 'gstreamer1.0-*' 'libgstreamer*' 'libsoup*' 'libopenexr*' xvfb xserver-common 'libwebkit*' 'libjavascriptcoregtk*' && rm /trim.sh
# Chromium still starts, renders text, and draws a page, as the user we run it as.
RUN set -eu; printf '<h1 id=a>x</h1><script>a.textContent="render"+"-ok"</script>' > /tmp/t.html; \
    for b in /opt/pw-cache/chromium-*/chrome-linux64/chrome /opt/pw-cache/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell; do \
      echo "== $b"; ! ldd "$b" | grep 'not found'; \
      setpriv --reuid 1000 --regid 1000 --clear-groups env HOME=/tmp/h "$b" --headless --no-sandbox --disable-gpu --disable-dev-shm-usage --user-data-dir=/tmp/h/p --screenshot=/tmp/h.png --dump-dom file:///tmp/t.html 2>/dev/null | grep render-ok; rm -rf /tmp/h /tmp/h.png; done; \
    fc-list | wc -l; rm -rf /tmp/t.html
