# Clears fixable findings in Seerr's image (docs/projects/image-patching.md).
#
# - npm: removed. It bundles tar 7.5.22 (~22 findings, fixed in tar 8 only) and
#   the server never runs it (it starts with "node dist/index.js").
# - node-gyp and tar 7.5.22 (22 findings): install-time tools. Only node-gyp and
#   sqlite3's build scripts load tar; the server uses Postgres here. Removed.
# - cross-spawn 7.0.6 -> 7.1.2: same major, same dependencies.
# - nodemailer 7.0.13 and 9.1.1 -> 10.2.1: extra copies pulled in by
#   email-templates, preview-email and mailparser. Seerr itself already sends
#   through its own 10.2.1, which the links now point to.
# - domutils 3 -> 4.1.2 and parse5 7 -> 8.1.1 (HTML handling for emails): new
#   majors, ES modules only, which Node 22 can load with require(). They get
#   their own copies of the libraries they need, so nothing else changes.
#   domutils-bridge.js adds back seven helpers that domutils 4 dropped.
#   check-html.js must give the same output before and after.
ARG BASE=registry.jupitertech.net/ghcr/seerr-team/seerr:v3.5.2@sha256:aadee014b40e28cf9aa4928bc9d1183a6eb08f8c44d543cddc9efdcb16549be2
FROM ${BASE} AS before
USER root
RUN --mount=type=bind,source=check-html.js,target=/app/check-html.js cd /app && node check-html.js > /before.txt && wc /before.txt

FROM ${BASE} AS libs
USER root
WORKDIR /new
RUN npm init -y >/dev/null && npm install --ignore-scripts --no-audit --no-fund --save-exact domutils@4.1.2 parse5@8.1.1 && npm ls --all && rm -f node_modules/.package-lock.json

FROM ${BASE}
USER root
ADD --checksum=sha256:0410553aef3843250cad63603c4d808217ac1ed9f16381879b8617696f64c101 https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.1.2.tgz /tmp/cs.tgz
COPY --from=libs --chown=node:node /new/node_modules /app/node_modules/.pnpm/html-libs-patched/node_modules
COPY --chown=node:node domutils-bridge.js /app/node_modules/.pnpm/html-libs-patched/bridge/domutils/index.js
RUN --mount=type=bind,source=check-html.js,target=/app/check-html.js --mount=type=bind,from=before,source=/before.txt,target=/tmp/before.txt set -eu; \
    test -d /usr/local/lib/node_modules/npm; rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; \
    cd /app/node_modules/.pnpm; \
    test -d tar@7.5.22; test -d cross-spawn@7.0.6; test -d nodemailer@10.2.1; \
    find /app/node_modules -type l \( -name tar -o -name node-gyp \) -delete; \
    rm -rf tar@7.5.22 node-gyp@12.2.0; \
    d=cross-spawn@7.0.6/node_modules/cross-spawn; o=$(stat -c %u:%g $d); rm -rf "$d"; mkdir "$d"; \
    tar -xzf /tmp/cs.tgz -C "$d" --strip-components=1; chown -R "$o" "$d"; rm /tmp/cs.tgz; \
    for l in email-templates@*/node_modules/nodemailer preview-email@*/node_modules/nodemailer mailparser@*/node_modules/nodemailer; do \
      test -L "$l"; ln -sfn ../../nodemailer@10.2.1/node_modules/nodemailer "$l"; done; \
    rm -rf nodemailer@7.0.13 nodemailer@9.1.1; \
    p=/app/node_modules/.pnpm/html-libs-patched; \
    node -e "const a=Object.keys(require('./domutils@3.2.2/node_modules/domutils')),b=require('$p/bridge/domutils'); const m=a.filter((k)=>typeof b[k]==='undefined'); if(m.length){console.error('missing',m);process.exit(1)}; console.log('all',a.length,'domutils names present')"; \
    for m in bridge/domutils node_modules/parse5; do n=${m##*/}; test -n "$(find . -type l -name $n)"; \
      for l in $(find . -type l -name $n); do ln -sfn $p/$m "$l"; done; done; \
    rm -rf domutils@3.1.0 domutils@3.2.2 parse5@7.3.0; \
    b=$(find /app/node_modules -type l \( -name nodemailer -o -name cross-spawn -o -name tar -o -name node-gyp -o -name domutils -o -name parse5 \) ! -exec test -e {} \; -print); test -z "$b" || { echo "broken links: $b"; exit 1; }; \
    cd /app; node -e "for (const m of ['nodemailer','email-templates','sqlite3','bcrypt','sharp']) { require(m); console.log('ok', m) }"; \
    node check-html.js > /tmp/after.txt; cmp /tmp/before.txt /tmp/after.txt; echo "HTML output identical"; rm /tmp/after.txt
USER node:node
