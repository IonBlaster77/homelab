# Second step: mysql2 and parse5 updated in the API's node_modules. Each keeps
# its own dependencies in a nested node_modules, so nothing else changes.
ARG BASE=registry.jupitertech.net/dockerhub/khak1s/arr-dashboard:2.25.4@sha256:db55693b759bfbb7888f0cdff398d2335499be4584594612668167d97f8ec44f
FROM registry.jupitertech.net/dockerhub/library/node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS libs
RUN set -eu; for p in mysql2@3.25.0 parse5@8.1.1; do n=${p%@*}; mkdir -p /t/$n; cd /t/$n; npm init -y >/dev/null; npm install --ignore-scripts --omit=dev --omit=peer "$p"; \
  mv node_modules/$n /t/out-$n; rm -rf node_modules/.package-lock.json node_modules/.bin; [ -z "$(ls -A node_modules)" ] || { mkdir -p /t/out-$n/node_modules; cp -r node_modules/. /t/out-$n/node_modules/; }; done
FROM ${BASE}
RUN set -eu; cd /app/api/node_modules/.pnpm; rm -rf mysql2@3.23.1_*/node_modules/mysql2 parse5@8.0.1/node_modules/parse5; ls -d mysql2@3.23.1_*
COPY --from=libs /t/out-mysql2/ /tmp/mysql2/
COPY --from=libs /t/out-parse5/ /app/api/node_modules/.pnpm/parse5@8.0.1/node_modules/parse5/
RUN set -eu; cd /app/api/node_modules/.pnpm; d=$(echo mysql2@3.23.1_*); mv /tmp/mysql2 "$d/node_modules/mysql2"; \
  node -e "const d='/app/api/node_modules/.pnpm/';const m=require('fs').readdirSync(d).find(x=>x.startsWith('mysql2@'));console.log(require(d+m+'/node_modules/mysql2/package.json').version, typeof require(d+m+'/node_modules/mysql2').createPool);import(d+'parse5@8.0.1/node_modules/parse5/dist/index.js').then(p=>console.log(p.serialize(p.parse('<p>ok'))))"
