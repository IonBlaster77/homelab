# Two libraries updated, docs/projects/image-patching.md:
#   effect 3.21.0 -> 3.22.1 (CVE-2026-121707), same major version
#   deepmerge-ts 7.1.5 -> 8.0.2 (CVE-2026-40345), a new major with the same calls
# Both are used by the Prisma command line tool (@prisma/config), when the web
# pod runs its database migrations at start. The files are swapped from npm's
# packages (pinned).
#
# domutils 3.2.2 -> 4.1.0 and cron-parser 4.9.0 -> 5.10.1, as in ../worker, but
# here Next.js compiles them into the web server's files. So the web server is
# built again from Langfuse's source at the same commit, with those two swapped
# before the compile. The rest of the image (Node, Prisma, migrations) stays
# upstream's.
#
# js-yaml 4.3.2 -> 4.3.3 (CVE-2026-162278) and @grpc/grpc-js 1.14.5 -> 1.14.6
# (CVE-2026-101915) the same way; libs.cjs must print the same with both.
FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS lib
ADD --checksum=sha256:94d00b7672f53dcb7482c3eea269ae0ce704ff138d07e9103a26433b2bb3d986 https://registry.npmjs.org/effect/-/effect-3.22.1.tgz /effect.tgz
ADD --checksum=sha256:262091e7457d221379bc6e7759df137c01af6553461bad6cd6d4aa3ff10f874c https://registry.npmjs.org/deepmerge-ts/-/deepmerge-ts-8.0.2.tgz /deepmerge-ts.tgz
RUN for p in effect deepmerge-ts; do mkdir -p /o/$p && tar -xzf /$p.tgz -C /o/$p --strip-components=1 || exit 1; done; chown -R 0:0 /o && chmod -R u=rwX,go=rX /o

FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS weblib
ADD --checksum=sha256:6033aa93cd344d2c0859bb7c8da48e18eff43e1c58a300c1ac0730a2d7229c11 https://registry.npmjs.org/domutils/-/domutils-4.1.0.tgz /domutils.tgz
ADD --checksum=sha256:c42bd0d96c5a10ebcfd938fa1fd97db12b9f592a485fb75d9aba5fa66e66d93b https://registry.npmjs.org/domhandler/-/domhandler-6.0.1.tgz /domhandler.tgz
ADD --checksum=sha256:bfeab994c9ff32e9a65c352e692b1e3a006f68c80f87a78ffb4ee0ac0105775c https://registry.npmjs.org/dom-serializer/-/dom-serializer-3.2.0.tgz /dom-serializer.tgz
ADD --checksum=sha256:078a496be3f33f3268f6749b3a5d45629f4b98beca1e53e3ef6d1ba2040811d5 https://registry.npmjs.org/domelementtype/-/domelementtype-3.0.0.tgz /domelementtype.tgz
ADD --checksum=sha256:f93f36ae30dbc07243b5ca8e060dee3713fc60968a9475715606c54fa48b48d9 https://registry.npmjs.org/entities/-/entities-9.0.0.tgz /entities.tgz
ADD --checksum=sha256:1cf22a8cbbe58fb57bea8a8d3e66f7f9c14a25b9a2382c1626f1df97e433d2b5 https://registry.npmjs.org/cron-parser/-/cron-parser-5.10.1.tgz /cron-parser.tgz
ADD --checksum=sha256:a8204ded396592e771777d42bf8772892b99cb5c785bff889e7a430cf761fb3c https://registry.npmjs.org/js-yaml/-/js-yaml-4.3.3.tgz /js-yaml.tgz
ADD --checksum=sha256:40ee123d883f7f786d298cd9abc1729d8b3e165d1817bb5df0dc1245ccb5b29d https://registry.npmjs.org/@grpc/grpc-js/-/grpc-js-1.14.6.tgz /grpc-js.tgz
COPY cron-parser-bridge.js /
RUN set -eu; x() { mkdir -p "$2"; tar -xzf /$1.tgz -C "$2" --strip-components=1; }; x domutils /o; \
    for p in domhandler dom-serializer domelementtype entities; do x $p /o/node_modules/$p; done; \
    x cron-parser /c; cp /cron-parser-bridge.js /c/bridge.js; sed -i 's#"main": "dist/index.js"#"main": "bridge.js"#' /c/package.json; grep -q '"bridge.js"' /c/package.json; \
    for p in js-yaml grpc-js; do x $p /n/$p; done; \
    chown -R 0:0 /o /c /n; chmod -R u=rwX,go=rX /o /c /n

FROM registry.jupitertech.net/dockerhub/library/node:26-trixie@sha256:92161bd46fb90ae229ff170d73c37f231bb152f52d2264b72b8ac5d00c760f21 AS build
RUN npm install -g turbo@2.11.14 pnpm@12.23.0
ADD https://github.com/langfuse/langfuse.git#c4270b9ee2cf12d7d65319808c51ac4e032d47e5 /src
WORKDIR /src
RUN turbo prune web --docker && mkdir /app && cp out/pnpm-lock.yaml out/pnpm-workspace.yaml /app/ && cp -r out/json/. /app/
WORKDIR /app
RUN pnpm install --frozen-lockfile
# The steps of upstream's web/Dockerfile ("builder"), after the swap.
ENV pnpm_config_verify_deps_before_run=false DOCKER_BUILD=1 NEXT_MANUAL_SIG_HANDLE=true NEXT_TELEMETRY_DISABLED=1 CI=true \
    NEXT_PUBLIC_BUILD_ID=c4270b9ee2cf12d7d65319808c51ac4e032d47e5 SENTRY_RELEASE=c4270b9ee2cf12d7d65319808c51ac4e032d47e5
COPY cron.cjs libs.cjs /tmp/
RUN set -eu; cp -r /src/out/full/. .; mkdir -p scripts/vitest; cp /src/scripts/vitest/ci-reporter.ts scripts/vitest/; \
    node packages/shared/clickhouse/scripts/prepare-migrations.mjs materialize packages/shared/clickhouse/migrations; rm -f web/src/middleware.ts; \
    node /tmp/cron.cjs /app/node_modules/.pnpm > /tmp/before; \
    node /tmp/libs.cjs > /tmp/before-libs; cat /tmp/before-libs; \
    d=/app/node_modules/.pnpm/js-yaml@4.3.2/node_modules/js-yaml; grep -q '"version": "4.3.2"' $d/package.json; rm -rf $d; \
    d=/app/node_modules/.pnpm/@grpc+grpc-js@1.14.5/node_modules/@grpc/grpc-js; grep -q '"version": "1.14.5"' $d/package.json; rm -rf $d; \
    rm -rf node_modules/.pnpm/domutils@3.2.2/node_modules/domutils node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser
COPY --from=weblib /o /app/node_modules/.pnpm/domutils@3.2.2/node_modules/domutils
COPY --from=weblib /c /app/node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser
COPY --from=weblib /n/js-yaml /app/node_modules/.pnpm/js-yaml@4.3.2/node_modules/js-yaml
COPY --from=weblib /n/grpc-js /app/node_modules/.pnpm/@grpc+grpc-js@1.14.5/node_modules/@grpc/grpc-js
RUN node /tmp/libs.cjs > /tmp/after-libs && diff /tmp/before-libs /tmp/after-libs && echo "same results with both versions"
RUN node /tmp/cron.cjs /app/node_modules/.pnpm > /tmp/after && diff /tmp/before /tmp/after && echo "same job times with both versions"
RUN NODE_OPTIONS=--max-old-space-size-percentage=75 turbo run build --filter=web...
RUN find web/.next/standalone -type f -name '*.nft.json' -delete && sh /src/scripts/docker/prune-node-modules.sh web/.next/standalone/node_modules; \
    ls web/.next/standalone web/.next/standalone/web; ls -d web/.next/standalone/node_modules/.pnpm/domutils* web/.next/standalone/node_modules/.pnpm/cron-parser*; \
    grep -h '"version"' web/.next/standalone/node_modules/.pnpm/domutils@3.2.2/node_modules/domutils/package.json web/.next/standalone/node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser/package.json || true

FROM registry.jupitertech.net/dockerhub/langfuse/langfuse:4.107.0@sha256:81af1b0608ef598ed221f9c01497ce15b1b8b61e11f8ad9a36af688552f5da80
USER root
RUN set -eu; cd /usr/local/lib/node_modules/prisma/node_modules; \
    grep -q '"version": "3.21.0"' effect/package.json; grep -q '"version": "7.1.5"' deepmerge-ts/package.json; \
    a=/app/node_modules/.pnpm/deepmerge-ts@7.1.5/node_modules/deepmerge-ts; grep -q '"version": "7.1.5"' $a/package.json; \
    rm -rf effect deepmerge-ts $a; \
    rm -rf /app/node_modules /app/web/.next /app/web/node_modules /app/web/public /app/web/server.js /app/web/otelIngestionWorker.js
COPY --from=build --chown=1001:1001 /app/web/.next/standalone /app/
COPY --from=build --chown=1001:1001 /app/web/.next/static /app/web/.next/static
COPY --from=build --chown=1001:1001 /app/web/public /app/web/public
RUN set -eu; a=/app/node_modules/.pnpm/deepmerge-ts@7.1.5/node_modules/deepmerge-ts; grep -q '"version": "7.1.5"' $a/package.json; rm -rf $a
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
