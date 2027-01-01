# Drops npm from the runtime image (docs/projects/image-patching.md).
# Built by the recipe beside it; not deployed on its own.
#
# The Node base image ships npm, and npm bundles its own copy of tar
# (7.5.22), which carries ~22 fixable Critical/High findings (fixed in tar 8,
# outside npm's ^7 range, so it can't be swapped in place). The app never runs
# npm: it starts with node directly ("node server.js"). Removing npm changes no code
# the app runs.
#
# BASE: the image with its OS packages updated (the recipe's osPatch step).
ARG BASE=registry.jupitertech.net/ghcr/fredrikburmester/streamystats-nextjs:v2.23.10@sha256:21467d414c9fca4ef39661416e952c8afc79e47e8095ceb6224ba2e0ee3be27e
FROM ${BASE}
USER root
RUN set -eu; test -d /usr/local/lib/node_modules/npm; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; \
    node --version
USER nextjs
