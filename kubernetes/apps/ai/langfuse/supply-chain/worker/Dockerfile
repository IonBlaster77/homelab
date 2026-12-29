# domutils 3.2.2 -> 4.1.0 (CVE-2026-145164, CVE-2026-145165) in the worker, which
# uses it (through html-to-text and htmlparser2) to turn emails into plain text.
# A new major version: it is an ES module, which this image's Node can load the
# old way too, and it brings its own newer helper packages (nested, so nothing
# else sees them). smoke.cjs compares its results with the old version's.
# cron-parser 4.9.0 -> 5.10.1 (CVE-2026-137058): BullMQ's timer for repeating
# jobs. cron-parser-bridge.js keeps the old name of the call; cron.cjs compares.
FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS lib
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
    chown -R 1001:1001 /o /c; chmod -R u=rwX,go=rX /o /c

FROM registry.jupitertech.net/dockerhub/langfuse/langfuse-worker:4.106.0@sha256:56bec8a199cd9905d38c5e00dfa374f5af272835672bca7e8c0db3577f74506f AS up
COPY smoke.cjs cron.cjs /tmp/
RUN node /tmp/smoke.cjs 3.2.2 > /tmp/before; node /tmp/cron.cjs > /tmp/before-cron; cat /tmp/before; tail -4 /tmp/before-cron

FROM registry.jupitertech.net/dockerhub/langfuse/langfuse-worker:4.106.0@sha256:56bec8a199cd9905d38c5e00dfa374f5af272835672bca7e8c0db3577f74506f AS new
RUN set -eu; d=/app/worker/node_modules/.pnpm/domutils@3.2.2/node_modules/domutils; grep -q '"version": "3.2.2"' $d/package.json; rm -rf $d; \
    d=/app/worker/node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser; grep -q '"version": "4.9.0"' $d/package.json; rm -rf $d
COPY --from=lib /o /app/worker/node_modules/.pnpm/domutils@3.2.2/node_modules/domutils
COPY --from=lib /c /app/worker/node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser

FROM new AS test
COPY smoke.cjs cron.cjs /tmp/
COPY --from=up /tmp/before /tmp/before-cron /tmp/
RUN set -eu; node /tmp/smoke.cjs 4.1.0 > /tmp/after; node -e 'const r = require("fs").readFileSync; require("assert").equal(r("/tmp/after", "utf8"), r("/tmp/before", "utf8"))'; node /tmp/cron.cjs > /tmp/after-cron; node -e 'const r = (f) => require("fs").readFileSync(f, "utf8").split("\\n"), b = r("/tmp/before-cron"), a = r("/tmp/after-cron"); const d = b.flatMap((l, i) => l === a[i] ? [] : ["- " + l, "+ " + a[i]]); if (d.length || a.length !== b.length) { console.error(d.join("\\n")); process.exit(1); }'; echo "same results with both versions" | tee /tmp/ok

FROM new
COPY --from=test /tmp/ok /tmp/ok
RUN rm /tmp/ok
