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
COPY --from=registry.jupitertech.net/dockerhub/langfuse/langfuse-worker:4.108.0@sha256:eac0b45afe9c5ed410aac1b4f4e18737100dac7be3bf44037945356a272980de / /target
RUN set -eu; p="nodejs nodejs-libs nodejs-full-i18n"; t="rpm --root /target"; \
    rpm --import /etc/pki/rpm-gpg/RPM-GPG-KEY-redhat-release; rpm -K /r/*.rpm; ! rpm -K /r/*.rpm | grep -v "digests signatures OK"; \
    $t -q nodejs | grep -q '^nodejs-26\.15\.0-.*\.lf1\.'; $t -ql $p | sort -u > /old; \
    $t -Uvh --noscripts --excludedocs --nosignature /r/*.rpm; $t -q $p; $t -ql $p | sort -u > /new; \
    comm -23 /old /new > /out/gone; echo "files the new version no longer has:"; cat /out/gone; \
    while read -r f; do if [ -e "/target$f" ] || [ -L "/target$f" ]; then echo "$f"; fi; done < /new > /files; find /target/var/lib/rpm | sed 's#^/target##' >> /files; \
    while read -r f; do while f=$(dirname "$f"); [ "$f" != / ]; do echo "$f"; done; done < /files | cat - /files | sort -u | sed 's#^/##' > /all; \
    mkdir /out/root; tar -C /target --no-recursion -cf - -T /all | tar -C /out/root -xpf -; chmod 0644 /out/fixes.js; du -sh /out/root

FROM registry.jupitertech.net/dockerhub/langfuse/langfuse-worker:4.108.0@sha256:eac0b45afe9c5ed410aac1b4f4e18737100dac7be3bf44037945356a272980de AS up
COPY smoke.cjs cron.cjs /tmp/
RUN node /tmp/smoke.cjs 3.2.2 > /tmp/before; node /tmp/cron.cjs > /tmp/before-cron; cat /tmp/before; tail -4 /tmp/before-cron

FROM registry.jupitertech.net/dockerhub/langfuse/langfuse-worker:4.108.0@sha256:eac0b45afe9c5ed410aac1b4f4e18737100dac7be3bf44037945356a272980de AS new
USER root
RUN --mount=type=bind,from=node26,source=/out,target=/mnt set -eu; while read -r f; do [ -d "$f" ] || rm -f "$f"; done < /mnt/gone; cp -a /mnt/root/. /
USER 1001
RUN set -eu; d=/app/worker/node_modules/.pnpm/domutils@3.2.2/node_modules/domutils; grep -q '"version": "3.2.2"' $d/package.json; rm -rf $d; \
    d=/app/worker/node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser; grep -q '"version": "4.9.0"' $d/package.json; rm -rf $d
COPY --from=lib /o /app/worker/node_modules/.pnpm/domutils@3.2.2/node_modules/domutils
COPY --from=lib /c /app/worker/node_modules/.pnpm/cron-parser@4.9.0/node_modules/cron-parser

FROM new AS test
RUN --mount=type=bind,from=node26,source=/out,target=/mnt set -eu; node /mnt/fixes.js; \
    node -e 'const a = require("assert"); a.equal(process.version, "v26.15.1"); a.equal(new Intl.DateTimeFormat("de", {month: "long"}).format(new Date(0)), "Januar"); console.log("node", process.version, "sqlite", process.versions.sqlite, "openssl", process.versions.openssl)'
COPY smoke.cjs cron.cjs /tmp/
COPY --from=up /tmp/before /tmp/before-cron /tmp/
RUN set -eu; node /tmp/smoke.cjs 4.1.0 > /tmp/after; node -e 'const r = require("fs").readFileSync; require("assert").equal(r("/tmp/after", "utf8"), r("/tmp/before", "utf8"))'; node /tmp/cron.cjs > /tmp/after-cron; node -e 'const r = (f) => require("fs").readFileSync(f, "utf8").split("\\n"), b = r("/tmp/before-cron"), a = r("/tmp/after-cron"); const d = b.flatMap((l, i) => l === a[i] ? [] : ["- " + l, "+ " + a[i]]); if (d.length || a.length !== b.length) { console.error(d.join("\\n")); process.exit(1); }'; echo "same results with both versions" | tee /tmp/ok

FROM new
COPY --from=test /tmp/ok /tmp/ok
RUN rm /tmp/ok
