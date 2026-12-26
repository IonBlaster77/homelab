# Second step: pip updated (its bundled msgpack and urllib3 have fixes), and
# node's own copy of npm replaced by a link to the newer npm the image also
# ships, which is the one on PATH. That npm gets the newest tar 7.
#
# Hermes records a digest of each tool folder in tools/facts.json, and an
# explicit install treats a folder that doesn't match as damaged. So: check the
# folders are upstream's, change them, record the new digests, then run Hermes'
# own check.
ARG BASE=registry.jupitertech.net/homelab/patched/hermes-agent:v0.23.6-patched.20261227@sha256:2d8da555e7e6d96cf1728f706acb9f866f9df451857e9fb521b0f45e54758631
FROM ${BASE}
USER root
COPY facts.py /tmp/facts.py
# Two steps on purpose: a folder swapped for a link in one step leaves no
# deletion marker, and Trivy keeps reporting the old files.
RUN set -eu; cd /opt/hermes; export PYTHONDONTWRITEBYTECODE=1; .venv/bin/python3 /tmp/facts.py check; \
  cd tools; m=npm-12.2.2-linux-x64/lib/node_modules/npm; test -f $m/package.json; \
  rm -rf node-26.12.1-linux-x64/lib/node_modules/npm; \
  cd /tmp; npm pack --silent tar@7.5.24; \
  [ "sha512-$(openssl dgst -sha512 -binary tar-7.5.24.tgz | base64 -w0)" = "sha512-to/OxuCk5DeVONcjjODT7aeoRq5NIPPlfPc0tNML+wLlnf6u5BcJz97Uukv3pT3jzorkFhUevylkAiBr+ZmV2w==" ]; \
  t=/opt/hermes/tools/$m/node_modules/tar; rm -rf $t; mkdir $t; tar -xzf tar-7.5.24.tgz -C $t --strip-components=1 --no-same-owner; rm tar-7.5.24.tgz; rm -rf /root/.npm; \
  p=$(echo /opt/hermes/tools/python-3.14.*-linux-x64/bin/python3); $p -m pip install --no-cache-dir --no-compile --upgrade pip==26.3.1; $p -m pip --version
RUN set -eu; cd /opt/hermes; export PYTHONDONTWRITEBYTECODE=1; \
  ln -s ../../../npm-12.2.2-linux-x64/lib/node_modules/npm tools/node-26.12.1-linux-x64/lib/node_modules/npm; \
  tools/node-26.12.1-linux-x64/bin/npm -v; .venv/bin/python3 /tmp/facts.py record; .venv/bin/python3 /tmp/facts.py check; rm /tmp/facts.py; \
  mkdir /tmp/t; cd /tmp/t; npm init -y >/dev/null; npm install --silent is-number@7.0.0; test -f node_modules/is-number/package.json; cd /; rm -rf /tmp/t /root/.npm
