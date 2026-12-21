# Drops npm from the runtime image (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# The Node base image ships npm, and npm bundles its own copy of tar
# (7.5.22), which carries ~22 fixable Critical/High findings (fixed in tar 8,
# outside npm's ^7 range, so it can't be swapped in place). The app never runs
# npm: it starts with node directly (the deployment runs "node dist/index.js", what the image's "npm start" ran). Removing npm changes no code
# the app runs.
#
# FROM: the image deployed before this step, pinned.
FROM registry.jupitertech.net/ghcr/seerr-team/seerr:v3.5.2@sha256:aadee014b40e28cf9aa4928bc9d1183a6eb08f8c44d543cddc9efdcb16549be2
USER root
RUN set -eu; test -d /usr/local/lib/node_modules/npm; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; \
    node --version
USER node:node
