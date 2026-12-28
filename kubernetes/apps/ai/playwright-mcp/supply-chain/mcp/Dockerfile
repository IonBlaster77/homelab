# Playwright with the MCP server and its browser built in, and without npm.
# npm was only there to download both at every pod start; its bundled tar 7 has
# 21 High findings fixed only in tar 8, whose new API npm can't use.
# Keep the version here the same as mcpVersion in playwright.patch.yaml.
ARG BASE=registry.jupitertech.net/mcr/playwright:v1.66.1-jammy@sha256:5998689d6e9096a1dcf8340e960a35fe4369b933bc0746d0e1ec83348e084673
FROM ${BASE}
USER root
RUN set -eu; export PLAYWRIGHT_BROWSERS_PATH=/opt/pw-cache; \
    npm install -g --no-audit --no-fund --prefix /opt/pw-mcp @playwright/mcp@0.0.88; \
    npm ls -g --prefix /opt/pw-mcp --all; \
    /opt/pw-mcp/bin/playwright-mcp install-browser chrome-for-testing; \
    ls /opt/pw-cache; chmod -R a+rX /opt/pw-mcp /opt/pw-cache; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm /root/.cache /tmp/*; \
    ls /usr/local/lib/node_modules /usr/local/bin; /opt/pw-mcp/bin/playwright-mcp --version
