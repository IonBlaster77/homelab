# Drops npm from the runtime image (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# The Node base image ships npm, and npm bundles its own copy of tar
# (7.5.22), which carries ~22 fixable Critical/High findings (fixed in tar 8,
# outside npm's ^7 range, so it can't be swapped in place). The app never runs
# npm: it starts with node directly ("node server.js"). Removing npm changes no code
# the app runs.
#
# FROM: the image deployed before this step, pinned.
FROM registry.jupitertech.net/ghcr/gethomepage/homepage:v2.11.0@sha256:4a82cc6e2cd63d709039a9ea8827274751a1bb04575ef354b8f7295c1d5403b3
USER root
RUN set -eu; test -d /usr/local/lib/node_modules/npm; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; \
    node --version
USER root
