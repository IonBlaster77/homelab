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
# - css-what 6 -> 8.1.0 (the same emails) and glob 10 -> 15.0.20 with minimatch
#   11.0.31 (how the database library finds its files): their own copies too.
#   glob-bridge.js keeps the order glob 10 returned files in.
# - cron-parser 4 -> 5.10.1 (when Seerr's jobs run): the two bridge files keep the
#   names node-schedule calls. check-libs.js must give the same output, too.
# - next 16.4.2 -> 16.4.5, axios 1.21 -> 1.22, semver: same major, swapped in place.
# - ua-parser-js 2.0.10 -> 2.0.11 and js-yaml 4.3.2 -> 4.3.3: same dependencies, swapped in place.
# - cacache, make-fetch-happen, @npmcli/fs, glob 13: only node-gyp used them.
ARG BASE=registry.jupitertech.net/ghcr/seerr-team/seerr:v3.5.2@sha256:aadee014b40e28cf9aa4928bc9d1183a6eb08f8c44d543cddc9efdcb16549be2
FROM ${BASE} AS before
USER root
RUN --mount=type=bind,source=check-html.js,target=/app/check-html.js --mount=type=bind,source=check-libs.js,target=/app/check-libs.js cd /app && node check-html.js > /before.txt && node check-libs.js | grep -v 'Commit Tag' > /before-libs.txt && wc /before*.txt && head -c 1500 /before-libs.txt && tail -8 /before-libs.txt | cut -c1-600

FROM ${BASE} AS libs
USER root
WORKDIR /new
RUN npm init -y >/dev/null && npm install --ignore-scripts --no-audit --no-fund --save-exact domutils@4.1.2 parse5@8.1.1 css-what@8.1.0 glob@15.0.20 minimatch@11.0.31 cron-parser@5.10.1 && npm ls --all && rm -f node_modules/.package-lock.json

FROM ${BASE}
USER root
ADD --checksum=sha256:0410553aef3843250cad63603c4d808217ac1ed9f16381879b8617696f64c101 https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.1.2.tgz /tmp/cs.tgz
ADD --checksum=sha256:a9b934c4deda237c1a269da4e68be28f39c7c5e07296a891e0a8346ce847ef97 https://registry.npmjs.org/next/-/next-16.4.5.tgz /tmp/next.tgz
ADD --checksum=sha256:93854c48def336bdb29bf00ebe22855d145d5103abb87cab0d018aa2bd558bc6 https://registry.npmjs.org/@next/env/-/env-16.4.5.tgz /tmp/env.tgz
ADD --checksum=sha256:4997e59e134f01f8b7fbd7ff94e71fe61ee46d6646f404a3344f758c4a5a31f8 https://registry.npmjs.org/axios/-/axios-1.22.0.tgz /tmp/axios.tgz
ADD --checksum=sha256:3fafae919f99dd61e0c6f33a703fba8b8d7f242f5b6df6834645e5617e133fc1 https://registry.npmjs.org/semver/-/semver-6.3.2.tgz /tmp/semver6.tgz
ADD --checksum=sha256:c6584c324e8b1e5d0403c6c16ee2b25dd61567c13f0449a58820350c21cd71bf https://registry.npmjs.org/semver/-/semver-7.8.6.tgz /tmp/semver7.tgz
ADD --checksum=sha256:62f1d2e8abeddbdcc12183abde96410f20ebf965541a0bbbac48c6370a0fe99f https://registry.npmjs.org/ua-parser-js/-/ua-parser-js-2.0.11.tgz /tmp/ua.tgz
ADD --checksum=sha256:a8204ded396592e771777d42bf8772892b99cb5c785bff889e7a430cf761fb3c https://registry.npmjs.org/js-yaml/-/js-yaml-4.3.3.tgz /tmp/jy.tgz
COPY --from=libs --chown=node:node /new/node_modules /app/node_modules/.pnpm/html-libs-patched/node_modules
COPY --chown=node:node domutils-bridge.js /app/node_modules/.pnpm/html-libs-patched/bridge/domutils/index.js
COPY --chown=node:node cron-parser-bridge.js /app/node_modules/.pnpm/html-libs-patched/bridge/cron-parser/index.js
COPY --chown=node:node glob-bridge.js /app/node_modules/.pnpm/html-libs-patched/bridge/glob/index.js
COPY --chown=node:node cron-date-bridge.js /app/node_modules/.pnpm/html-libs-patched/bridge/cron-parser/lib/date.js
RUN --mount=type=bind,source=check-html.js,target=/app/check-html.js --mount=type=bind,source=check-libs.js,target=/app/check-libs.js --mount=type=bind,from=before,source=/before.txt,target=/tmp/before.txt --mount=type=bind,from=before,source=/before-libs.txt,target=/tmp/before-libs.txt set -eu; \
    test -d /usr/local/lib/node_modules/npm; rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; \
    cd /app/node_modules/.pnpm; \
    test -d tar@7.5.22; test -d cross-spawn@7.0.6; test -d nodemailer@10.2.1; \
    find /app/node_modules -type l \( -name tar -o -name node-gyp \) -delete; \
    rm -rf tar@7.5.22 node-gyp@12.2.0; \
    find /app/node_modules -type l \( -name cacache -o -name make-fetch-happen \) -delete; rm -rf cacache@20.0.4 make-fetch-happen@15.0.5 @npmcli+fs@5.0.0 glob@13.0.6; \
    swap() { test -f "$2/package.json"; o=$(stat -c %u:%g "$2"); rm -rf "$2"; mkdir "$2"; tar -xzf "/tmp/$1.tgz" -C "$2" --strip-components=1; chown -R "$o" "$2"; echo "$(node -p "const p=JSON.parse(require('fs').readFileSync('$2/package.json'));p.name+' '+p.version")"; }; \
    swap cs cross-spawn@7.0.6/node_modules/cross-spawn; swap next "$(echo next@16.4.2_*)/node_modules/next"; swap env @next+env@16.4.2/node_modules/@next/env; \
    swap axios axios@1.21.0/node_modules/axios; swap semver6 semver@6.3.1/node_modules/semver; swap semver7 semver@7.7.4/node_modules/semver; swap semver7 semver@7.8.5/node_modules/semver; \
    swap ua ua-parser-js@2.0.10/node_modules/ua-parser-js; swap jy js-yaml@4.3.2/node_modules/js-yaml; rm /tmp/*.tgz; \
    for l in email-templates@*/node_modules/nodemailer preview-email@*/node_modules/nodemailer mailparser@*/node_modules/nodemailer; do \
      test -L "$l"; ln -sfn ../../nodemailer@10.2.1/node_modules/nodemailer "$l"; done; \
    rm -rf nodemailer@7.0.13 nodemailer@9.1.1; \
    p=/app/node_modules/.pnpm/html-libs-patched; \
    node -e "const a=Object.keys(require('./domutils@3.2.2/node_modules/domutils')),b=require('$p/bridge/domutils'); const m=a.filter((k)=>typeof b[k]==='undefined'); if(m.length){console.error('missing',m);process.exit(1)}; console.log('all',a.length,'domutils names present')"; \
    for m in bridge/domutils bridge/cron-parser node_modules/parse5 node_modules/css-what bridge/glob node_modules/minimatch; do n=${m##*/}; test -n "$(find . -type l -name $n)"; \
      for l in $(find . -type l -name $n ! -path "*/@types/*" ! -path "./multimatch@*" ! -path "./html-libs-patched/*"); do ln -sfn $p/$m "$l"; done; done; \
    rm -rf domutils@3.1.0 domutils@3.2.2 parse5@7.3.0 css-what@6.1.0 cron-parser@4.9.0 glob@10.5.0 minimatch@9.0.9 minimatch@10.2.6; \
    b=$(find /app/node_modules -type l \( -name nodemailer -o -name cross-spawn -o -name tar -o -name node-gyp -o -name domutils -o -name parse5 -o -name css-what -o -name cron-parser -o -name glob -o -name minimatch -o -name semver -o -name axios -o -name next \) ! -exec test -e {} \; -print); test -z "$b" || { echo "broken links: $b"; exit 1; }; \
    cd /app; node -e "for (const m of ['nodemailer','email-templates','sqlite3','bcrypt','sharp','next','axios','semver','typeorm','node-schedule']) { require(m); console.log('ok', m) }"; \
    node check-html.js > /tmp/after.txt; cmp /tmp/before.txt /tmp/after.txt; echo "HTML output identical"; \
    node check-libs.js | grep -v 'Commit Tag' > /tmp/after-libs.txt; diff /tmp/before-libs.txt /tmp/after-libs.txt; echo "job times and database files identical"; rm /tmp/after.txt /tmp/after-libs.txt
USER node:node
