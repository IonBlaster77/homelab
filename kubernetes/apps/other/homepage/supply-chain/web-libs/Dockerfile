# Drops npm and updates four libraries (docs/projects/image-patching.md).
#
# npm: the Node base image ships it, with its own old libraries. The app starts
# with node directly and never runs npm.
#
# Libraries, loaded from node_modules at run time (not compiled into the server):
#   ws 8.23.1 -> 8.23.4 (CVE-2026-162250 to -162253)
#   fast-xml-parser 5.8.0 -> 5.12.2 (CVE-2026-141469, CVE-2026-126066), with the
#     newer helpers it needs beside it, so nothing else sees them. gamedig uses it.
#   semver 7.8.5 -> 7.8.6 (CVE-2026-137201), @grpc/grpc-js 1.14.5 -> 1.14.6
#     (CVE-2026-101915)
#     (strnum 2.5.1 needs anynum: without it every live card answered 500.)
# check.cjs must print the same with the old and the new files, and the real
# server must answer a live-card request (/api/services/proxy) the same way.
ARG BASE=registry.jupitertech.net/ghcr/gethomepage/homepage:v2.11.0@sha256:4a82cc6e2cd63d709039a9ea8827274751a1bb04575ef354b8f7295c1d5403b3
FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS lib
ADD --checksum=sha256:59990f8b4b3109a7ad3ce00796bf5bfc59a87e2897e9d104b799e0517339ac76 https://registry.npmjs.org/ws/-/ws-8.23.4.tgz /ws.tgz
ADD --checksum=sha256:c6584c324e8b1e5d0403c6c16ee2b25dd61567c13f0449a58820350c21cd71bf https://registry.npmjs.org/semver/-/semver-7.8.6.tgz /semver.tgz
ADD --checksum=sha256:40ee123d883f7f786d298cd9abc1729d8b3e165d1817bb5df0dc1245ccb5b29d https://registry.npmjs.org/@grpc/grpc-js/-/grpc-js-1.14.6.tgz /grpc-js.tgz
ADD --checksum=sha256:050c485e92a1e98e4cf0c3fe9880ba4fbe98af10e7e840c2c4aa089e5c72a052 https://registry.npmjs.org/fast-xml-parser/-/fast-xml-parser-5.12.2.tgz /fast-xml-parser.tgz
ADD --checksum=sha256:6ef0c9c85bfa75b0592d6216f66ecf98eda4e1434bb0c5f0fa4fa90dd71a6319 https://registry.npmjs.org/fast-xml-builder/-/fast-xml-builder-1.3.4.tgz /fast-xml-builder.tgz
ADD --checksum=sha256:705d5c67f0438588aded995c6f88fee65495d0bf6a785a5fa2c448a2fb1f341a https://registry.npmjs.org/anynum/-/anynum-1.0.1.tgz /anynum.tgz
ADD --checksum=sha256:a501b52ebf8236b2264e98b23000ca67e30d0d6cbb2815a041e8b2c0e3818a36 https://registry.npmjs.org/path-expression-matcher/-/path-expression-matcher-1.6.2.tgz /path-expression-matcher.tgz
ADD --checksum=sha256:ced67dded4b9d8122292bc5f41e0c5e65fee378c4fb902e3680790abcb1b90bd https://registry.npmjs.org/strnum/-/strnum-2.5.1.tgz /strnum.tgz
ADD --checksum=sha256:92a4b57cb7f923dc7f343361d62773608c84ab00579bf27708701f75b3ef9427 https://registry.npmjs.org/is-unsafe/-/is-unsafe-2.0.4.tgz /is-unsafe.tgz
ADD --checksum=sha256:d0edd031bfa8d34164c1f4fa82568538dc00dba7db7ced471480f02952fcbdac https://registry.npmjs.org/xml-naming/-/xml-naming-0.3.1.tgz /xml-naming.tgz
ADD --checksum=sha256:3b7cbfe696f570ada57df3eb6981f6c668737a2158ec88a53134f243f9f1db8e https://registry.npmjs.org/@nodable/entities/-/entities-3.1.0.tgz /entities.tgz
RUN set -eu; x() { mkdir -p "$2"; tar -xzf /$1.tgz -C "$2" --strip-components=1; }; for p in ws semver grpc-js fast-xml-parser; do x $p /o/$p; done; \
    for p in anynum fast-xml-builder path-expression-matcher strnum is-unsafe xml-naming; do x $p /o/fast-xml-parser/node_modules/$p; done; x entities /o/fast-xml-parser/node_modules/@nodable/entities; \
    chown -R 1000:1000 /o; chmod -R u=rwX,go=rX /o

FROM ${BASE} AS before
COPY check.cjs /tmp/
RUN node /tmp/check.cjs > /tmp/before && node /tmp/check.cjs server >> /tmp/before && cat /tmp/before

FROM ${BASE} AS new
USER root
RUN set -eu; test -d /usr/local/lib/node_modules/npm; rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; \
    d=/app/node_modules/.pnpm/ws@8.23.1/node_modules/ws; grep -q '"version": "8.23.1"' $d/package.json; rm -rf $d; \
    d=/app/node_modules/.pnpm/semver@7.8.5/node_modules/semver; grep -q '"version": "7.8.5"' $d/package.json; rm -rf $d; \
    d=/app/node_modules/.pnpm/@grpc+grpc-js@1.14.5/node_modules/@grpc/grpc-js; grep -q '"version": "1.14.5"' $d/package.json; rm -rf $d; \
    d=/app/node_modules/.pnpm/fast-xml-parser@5.8.0/node_modules/fast-xml-parser; grep -q '"version": "5.8.0"' $d/package.json; rm -rf $d
COPY --from=lib /o/ws /app/node_modules/.pnpm/ws@8.23.1/node_modules/ws
COPY --from=lib /o/semver /app/node_modules/.pnpm/semver@7.8.5/node_modules/semver
COPY --from=lib /o/grpc-js /app/node_modules/.pnpm/@grpc+grpc-js@1.14.5/node_modules/@grpc/grpc-js
COPY --from=lib /o/fast-xml-parser /app/node_modules/.pnpm/fast-xml-parser@5.8.0/node_modules/fast-xml-parser

FROM new AS test
COPY check.cjs /tmp/
COPY --from=before /tmp/before /tmp/before
RUN set -eu; node /tmp/check.cjs > /tmp/after; node /tmp/check.cjs server >> /tmp/after; diff /tmp/before /tmp/after; echo "same results with both versions" | tee /tmp/ok

FROM new
COPY --from=test /tmp/ok /tmp/ok
RUN rm /tmp/ok
