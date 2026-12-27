# Two libraries updated, docs/projects/image-patching.md:
#   effect 3.21.0 -> 3.22.1 (CVE-2026-121707), same major version
#   deepmerge-ts 7.1.5 -> 8.0.2 (CVE-2026-40345), a new major with the same calls
# Both are used by the Prisma command line tool (@prisma/config), when the web
# pod runs its database migrations at start. The files are swapped from npm's
# packages (pinned).
FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS lib
ADD --checksum=sha256:94d00b7672f53dcb7482c3eea269ae0ce704ff138d07e9103a26433b2bb3d986 https://registry.npmjs.org/effect/-/effect-3.22.1.tgz /effect.tgz
ADD --checksum=sha256:262091e7457d221379bc6e7759df137c01af6553461bad6cd6d4aa3ff10f874c https://registry.npmjs.org/deepmerge-ts/-/deepmerge-ts-8.0.2.tgz /deepmerge-ts.tgz
RUN for p in effect deepmerge-ts; do mkdir -p /o/$p && tar -xzf /$p.tgz -C /o/$p --strip-components=1 || exit 1; done; chown -R 0:0 /o && chmod -R u=rwX,go=rX /o

FROM registry.jupitertech.net/dockerhub/langfuse/langfuse:4.106.0@sha256:f5d2dcdb0aed496dd70d8fc38838e14742507de3ad3b8c0b9e136a91048e8a39
USER root
RUN set -eu; cd /usr/local/lib/node_modules/prisma/node_modules; \
    grep -q '"version": "3.21.0"' effect/package.json; grep -q '"version": "7.1.5"' deepmerge-ts/package.json; \
    a=/app/node_modules/.pnpm/deepmerge-ts@7.1.5/node_modules/deepmerge-ts; grep -q '"version": "7.1.5"' $a/package.json; \
    rm -rf effect deepmerge-ts $a
COPY --from=lib /o/effect /usr/local/lib/node_modules/prisma/node_modules/effect
COPY --from=lib /o/deepmerge-ts /usr/local/lib/node_modules/prisma/node_modules/deepmerge-ts
COPY --from=lib /o/deepmerge-ts /app/node_modules/.pnpm/deepmerge-ts@7.1.5/node_modules/deepmerge-ts
USER 1001
RUN set -eu; cd /usr/local/lib/node_modules/prisma/node_modules/@prisma/config; \
    node -e 'const a = require("assert"); a.equal(require("effect/package.json").version, "3.22.1"); a.equal(JSON.parse(require("fs").readFileSync("../../deepmerge-ts/package.json")).version, "8.0.2"); a.deepEqual(require("deepmerge-ts").deepmerge({x: {a: 1, l: [1]}}, {x: {b: 2, l: [2]}}), {x: {a: 1, b: 2, l: [1, 2]}}); require("@prisma/config"); console.log("config loads")'; \
    mkdir /tmp/c; printf 'export default { schema: "/app/packages/shared/prisma/schema.prisma" }\n' > /tmp/c/prisma.config.mjs; \
    node -e 'require("@prisma/config").loadConfigFromFile({configRoot: "/tmp/c", configFile: "/tmp/c/prisma.config.mjs"}).then(r => { if (r.error || !String(r.config.schema).endsWith("schema.prisma")) { console.error(r); process.exit(1); } console.log("config file read"); })'; \
    rm -r /tmp/c; \
    cd /app; DATABASE_URL=postgresql://x:x@localhost/x DIRECT_URL=postgresql://x:x@localhost/x prisma validate --schema=./packages/shared/prisma/schema.prisma
