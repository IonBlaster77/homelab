# Second step: pip updated (its bundled msgpack and urllib3 have fixes), and
# node's own copy of npm replaced by a link to the newer npm the image also
# ships, which is the one on PATH.
#
# Hermes records a digest of each tool folder in tools/facts.json, and an
# explicit install treats a folder that doesn't match as damaged. So: check the
# folders are upstream's, change them, record the new digests, then run Hermes'
# own check.
ARG BASE=registry.jupitertech.net/dockerhub/nousresearch/hermes-agent:v0.23.6@sha256:0baca7f8fc79c3cac0b06d3537e8d2e98b5ee1283f2d7d73a763d42cabfa579b
FROM ${BASE}
USER root
COPY facts.py /tmp/facts.py
RUN set -eu; cd /opt/hermes; export PYTHONDONTWRITEBYTECODE=1; .venv/bin/python3 /tmp/facts.py check; \
  cd tools; test -f npm-12.2.2-linux-x64/lib/node_modules/npm/package.json; \
  n=node-26.12.1-linux-x64/lib/node_modules/npm; test -d $n; rm -rf $n; \
  ln -s ../../../npm-12.2.2-linux-x64/lib/node_modules/npm $n; node-26.12.1-linux-x64/bin/npm -v; /usr/local/bin/npm -v; \
  p=$(echo python-3.14.*-linux-x64/bin/python3); $p -m pip install --no-cache-dir --no-compile --upgrade pip==26.3.1; $p -m pip --version; \
  cd ..; .venv/bin/python3 /tmp/facts.py record; .venv/bin/python3 /tmp/facts.py check; rm /tmp/facts.py
