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
ARG BASE=registry.jupitertech.net/ghcr/fredrikburmester/streamystats-nextjs:v2.23.9@sha256:2e92a8e0692d22bb816ce20393b69247c1b1e44d5f69f4697fb98201da69bbac
FROM ${BASE}
USER root
RUN set -eu; test -d /usr/local/lib/node_modules/npm; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; \
    node --version
USER nextjs
