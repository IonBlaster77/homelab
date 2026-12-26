# Second step: pip updated (its bundled msgpack and urllib3 have fixes), and
# node's own copy of npm replaced by a link to the newer npm the image also
# ships, which is the one on PATH.
ARG BASE=registry.jupitertech.net/dockerhub/nousresearch/hermes-agent:v0.23.6@sha256:0baca7f8fc79c3cac0b06d3537e8d2e98b5ee1283f2d7d73a763d42cabfa579b
FROM ${BASE}
USER root
RUN set -eu; cd /opt/hermes/tools; \
  test -f npm-12.2.2-linux-x64/lib/node_modules/npm/package.json; n=node-26.12.1-linux-x64/lib/node_modules/npm; test -d $n; rm -rf $n; \
  ln -s ../../../npm-12.2.2-linux-x64/lib/node_modules/npm $n; node-26.12.1-linux-x64/bin/npm -v; /usr/local/bin/npm -v; \
  p=$(echo python-3.14.*-linux-x64/bin/python3); $p -m pip install --no-cache-dir --no-compile --upgrade pip==26.3.1; $p -m pip --version
