# effect 3.21.0 -> 3.22.1 (CVE-2026-121707) inside the Prisma command line tool,
# docs/projects/image-patching.md. Only @prisma/config uses it, when the web pod
# runs its database migrations at start. Same major version and the same
# dependencies; the files are swapped from npm's package (pinned).
FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS lib
ADD --checksum=sha256:94d00b7672f53dcb7482c3eea269ae0ce704ff138d07e9103a26433b2bb3d986 https://registry.npmjs.org/effect/-/effect-3.22.1.tgz /e.tgz
RUN mkdir /effect && tar -xzf /e.tgz -C /effect --strip-components=1 && chown -R 0:0 /effect && chmod -R u=rwX,go=rX /effect

FROM registry.jupitertech.net/dockerhub/langfuse/langfuse:4.106.0@sha256:f5d2dcdb0aed496dd70d8fc38838e14742507de3ad3b8c0b9e136a91048e8a39
USER root
RUN set -eu; cd /usr/local/lib/node_modules/prisma/node_modules/effect; grep -q '"version": "3.21.0"' package.json; cd ..; rm -rf effect
COPY --from=lib /effect /usr/local/lib/node_modules/prisma/node_modules/effect
USER 1001
RUN set -eu; cd /usr/local/lib/node_modules/prisma/node_modules/@prisma/config; \
    node -e 'if (require("effect/package.json").version !== "3.22.1") process.exit(1); require("@prisma/config"); console.log("config loads")'; \
    cd /app; DATABASE_URL=postgresql://x:x@localhost/x DIRECT_URL=postgresql://x:x@localhost/x prisma validate --schema=./packages/shared/prisma/schema.prisma
