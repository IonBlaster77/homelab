# npm bundles its own copy of tar (the init container needs npm). 7.5.24 fixes
# one High within npm's allowed range; the others need tar 8, a major version npm
# doesn't support yet. Removed and copied in two steps, so scanners see the old
# copy go.
ARG BASE=registry.jupitertech.net/mcr/playwright:v1.66.1-jammy@sha256:5998689d6e9096a1dcf8340e960a35fe4369b933bc0746d0e1ec83348e084673
FROM ${BASE} AS new
USER root
RUN set -eu; mkdir /new; cd /new; npm pack --silent tar@7.5.24; \
    echo "sha512-to/OxuCk5DeVONcjjODT7aeoRq5NIPPlfPc0tNML+wLlnf6u5BcJz97Uukv3pT3jzorkFhUevylkAiBr+ZmV2w==  tar-7.5.24.tgz" | node -e 'const [w]=require("fs").readFileSync(0,"utf8").split(" ");const h="sha512-"+require("crypto").createHash("sha512").update(require("fs").readFileSync("tar-7.5.24.tgz")).digest("base64");if(h!==w){console.error("integrity",h);process.exit(1)}'; \
    tar xzf tar-7.5.24.tgz; test -f package/package.json
FROM ${BASE}
USER root
RUN test -d /usr/local/lib/node_modules/npm/node_modules/tar && rm -rf /usr/local/lib/node_modules/npm/node_modules/tar
COPY --from=new /new/package/ /usr/local/lib/node_modules/npm/node_modules/tar/
# npm still unpacks a package
RUN set -eu; npm ls -g --depth 0; d=$(mktemp -d); npm install --prefix "$d" --no-audit --no-fund is-number@7.0.0; test -f "$d/node_modules/is-number/package.json"; rm -rf "$d" /root/.npm
