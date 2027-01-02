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
COPY cron-parser-bridge.js /
RUN set -eu; x() { mkdir -p "$2"; tar -xzf /$1.tgz -C "$2" --strip-components=1; }; x domutils /o; \
    for p in domhandler dom-serializer domelementtype entities; do x $p /o/node_modules/$p; done; \
    x cron-parser /c; cp /cron-parser-bridge.js /c/bridge.js; sed -i 's#"main": "dist/index.js"#"main": "bridge.js"#' /c/package.json; grep -q '"bridge.js"' /c/package.json; \
    chown -R 0:0 /o /c; chmod -R u=rwX,go=rX /o /c

FROM registry.jupitertech.net/dockerhub/library/node:26-trixie@sha256:92161bd46fb90ae229ff170d73c37f231bb152f52d2264b72b8ac5d00c760f21 AS build
RUN npm install -g turbo@2.11.14 pnpm@12.23.0
ADD https://github.com/langfuse/langfuse.git#e83606d00a3a80177bd26ecfeb55b4b483602ec1 /src
WORKDIR /src
RUN turbo prune web --docker && mkdir /app && cp out/pnpm-lock.yaml out/pnpm-workspace.yaml /app/ && cp -r out/json/. /app/
WORKDIR /app
RUN pnpm install --frozen-lockfile
# The steps of upstream's web/Dockerfile ("builder"), after the swap.
ENV pnpm_config_verify_deps_before_run=false DOCKER_BUILD=1 NEXT_MANUAL_SIG_HANDLE=true NEXT_TELEMETRY_DISABLED=1 CI=true \
    NEXT_PUBLIC_BUILD_ID=e83606d00a3a80177bd26ecfeb55b4b483602ec1 SENTRY_RELEASE=e83606d00a3a80177bd26ecfeb55b4b483602ec1
COPY cron.cjs /tmp/
RUN set -eu; cp -r /src/out/full/. .; mkdir -p scripts/vitest; cp /src/scripts/vitest/ci-reporter.ts scripts/vitest/; \
    node packages/shared/clickhouse/scripts/prepare-migrations.mjs materialize packages/shared/clickhouse/migrations; rm -f web/src/middleware.ts; \
    node /tmp/cron.cjs /app/node_modules/.pnpm > /tmp/before; \
    rm -rf node_modules/.pnpm/domutils@3.2.2/node_modules/domutils node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser
COPY --from=weblib /o /app/node_modules/.pnpm/domutils@3.2.2/node_modules/domutils
COPY --from=weblib /c /app/node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser
RUN node /tmp/cron.cjs /app/node_modules/.pnpm > /tmp/after && diff /tmp/before /tmp/after && echo "same job times with both versions"
RUN NODE_OPTIONS=--max-old-space-size-percentage=75 turbo run build --filter=web...
RUN find web/.next/standalone -type f -name '*.nft.json' -delete && sh /src/scripts/docker/prune-node-modules.sh web/.next/standalone/node_modules; \
    ls web/.next/standalone web/.next/standalone/web; ls -d web/.next/standalone/node_modules/.pnpm/domutils* web/.next/standalone/node_modules/.pnpm/cron-parser*; \
    grep -h '"version"' web/.next/standalone/node_modules/.pnpm/domutils@3.2.2/node_modules/domutils/package.json web/.next/standalone/node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser/package.json || true

# Node 26.15.0 -> 26.15.1 (SQLite inside it: CVE-2026-154739, CVE-2026-154740), from
# Red Hat's repository. Langfuse installs its own rebuild of 26.15.0 to have the
# JSON.parse fix (CVE-2026-143945) early; 26.15.1 should have that too, so Langfuse's
# own test for it runs in the finished image. The image has no rpm, so the update is
# done here, on a copy, and only the packages' files and the package list are taken.
FROM registry.access.redhat.com/ubi9/ubi:9.9-1798025677@sha256:2d21cd0f4df65ece0483d3c4469887d09070077ebef20efb9f3da67016718096 AS node26
ADD --checksum=sha256:8cddb0f62edcf8607aecadb3a28a50b9ebfd22fd0b08fd934d771c87cb95ca31 https://cdn-ubi.redhat.com/content/public/ubi/dist/ubi9/9/x86_64/appstream/os/Packages/n/nodejs-26.15.1-2.module+el9.9.0+25661+8685f9e9.x86_64.rpm /r/
ADD --checksum=sha256:9744828c745a830e674d2ba92a5c06855dd41dfadd06e16f9222c10f5d3528e1 https://cdn-ubi.redhat.com/content/public/ubi/dist/ubi9/9/x86_64/appstream/os/Packages/n/nodejs-libs-26.15.1-2.module+el9.9.0+25661+8685f9e9.x86_64.rpm /r/
ADD --checksum=sha256:cfa5c4c7be48eab3c8997cb7ed366edb16a273d2e91c9312c72d26b176094ecd https://cdn-ubi.redhat.com/content/public/ubi/dist/ubi9/9/x86_64/appstream/os/Packages/n/nodejs-full-i18n-26.15.1-2.module+el9.9.0+25661+8685f9e9.x86_64.rpm /r/
ADD --checksum=sha256:68ba804849b234803c6a39a9fc61e3f56a28e4424eda0c0109fefc7a732aa7a5 https://raw.githubusercontent.com/langfuse/langfuse/e83606d00a3a80177bd26ecfeb55b4b483602ec1/scripts/docker/nodejs-rpm/test-node-security-fixes.js /out/fixes.js
COPY --from=registry.jupitertech.net/dockerhub/langfuse/langfuse:4.108.0@sha256:0ae6de26017759d5e1fdb1733ecf6f52b07662aa2e54aaf3629586f6569413eb / /target
RUN set -eu; p="nodejs nodejs-libs nodejs-full-i18n"; t="rpm --root /target"; \
    rpm --import /etc/pki/rpm-gpg/RPM-GPG-KEY-redhat-release; rpm -K /r/*.rpm; ! rpm -K /r/*.rpm | grep -v "digests signatures OK"; \
    $t -q nodejs | grep -q '^nodejs-26\.15\.0-.*\.lf1\.'; $t -ql $p | sort -u > /old; \
    $t -Uvh --noscripts --excludedocs --nosignature /r/*.rpm; $t -q $p; $t -ql $p | sort -u > /new; \
    comm -23 /old /new > /out/gone; echo "files the new version no longer has:"; cat /out/gone; \
    while read -r f; do if [ -e "/target$f" ] || [ -L "/target$f" ]; then echo "$f"; fi; done < /new > /files; find /target/var/lib/rpm | sed 's#^/target##' >> /files; \
    while read -r f; do while f=$(dirname "$f"); [ "$f" != / ]; do echo "$f"; done; done < /files | cat - /files | sort -u | sed 's#^/##' > /all; \
    mkdir /out/root; tar -C /target --no-recursion -cf - -T /all | tar -C /out/root -xpf -; chmod 0644 /out/fixes.js; du -sh /out/root

FROM registry.jupitertech.net/dockerhub/langfuse/langfuse:4.108.0@sha256:0ae6de26017759d5e1fdb1733ecf6f52b07662aa2e54aaf3629586f6569413eb
USER root
RUN --mount=type=bind,from=node26,source=/out,target=/mnt set -eu; while read -r f; do [ -d "$f" ] || rm -f "$f"; done < /mnt/gone; cp -a /mnt/root/. /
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
RUN --mount=type=bind,from=node26,source=/out,target=/mnt set -eu; node /mnt/fixes.js; \
    node -e 'const a = require("assert"); a.equal(process.version, "v26.15.1"); a.equal(new Intl.DateTimeFormat("de", {month: "long"}).format(new Date(0)), "Januar"); console.log("node", process.version, "sqlite", process.versions.sqlite, "openssl", process.versions.openssl)'
RUN set -eu; cd /usr/local/lib/node_modules/prisma/node_modules/@prisma/config; \
    node -e 'const a = require("assert"); a.equal(require("effect/package.json").version, "3.22.1"); a.equal(JSON.parse(require("fs").readFileSync("../../deepmerge-ts/package.json")).version, "8.0.2"); a.deepEqual(require("deepmerge-ts").deepmerge({x: {a: 1, l: [1]}}, {x: {b: 2, l: [2]}}), {x: {a: 1, b: 2, l: [1, 2]}}); require("@prisma/config"); console.log("config loads")'; \
    mkdir /tmp/c; printf 'export default { schema: "/app/packages/shared/prisma/schema.prisma" }\n' > /tmp/c/prisma.config.mjs; \
    node -e 'require("@prisma/config").loadConfigFromFile({configRoot: "/tmp/c", configFile: "/tmp/c/prisma.config.mjs"}).then(r => { if (r.error || !String(r.config.schema).endsWith("schema.prisma")) { console.error(r); process.exit(1); } console.log("config file read"); })'; \
    rm -r /tmp/c; \
    cd /app; DATABASE_URL=postgresql://x:x@localhost/x DIRECT_URL=postgresql://x:x@localhost/x prisma validate --schema=./packages/shared/prisma/schema.prisma
