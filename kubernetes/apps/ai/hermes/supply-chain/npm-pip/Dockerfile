# Second step: npm removed, pip, pypdf and uv updated, Photon's node packages removed.
#
# npm: its built-in tar has 21 High findings fixed only in tar 8, which npm can't
# use yet. Nothing here needs npm (the MCP servers are web addresses). Without it
# Hermes can't install npx-based MCP servers or npm language servers.
# Photon (iMessage bridge): not used here; its node packages have 3 findings.
# pypdf 6 -> 7: used only by the pdf skill's scripts, which pdf-smoke.py runs
# with both versions.
#
# uv: 0.13.5 -> 0.14.0 for the TLS library inside it. The folder keeps its name,
# because Hermes' records and the deployment's setup steps look for it there.
#
# Hermes records a digest of each tool folder in tools/facts.json, and an
# explicit install treats a folder that doesn't match as damaged. So: check the
# folders are upstream's, change them, record the new digests, then run Hermes'
# own check.
ARG BASE=registry.jupitertech.net/dockerhub/nousresearch/hermes-agent:v0.23.6@sha256:0baca7f8fc79c3cac0b06d3537e8d2e98b5ee1283f2d7d73a763d42cabfa579b
FROM ${BASE}
USER root
ADD --checksum=sha256:5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9 https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz /tmp/uv.tgz
COPY facts.py pdf-smoke.py /tmp/s/
RUN set -eu; cd /opt/hermes; export PYTHONDONTWRITEBYTECODE=1; py=/opt/hermes/.venv/bin/python3; \
  $py /tmp/s/facts.py check node npm python uv; $py /tmp/s/pdf-smoke.py > /tmp/pdf-before; \
  n=tools/node-26.12.1-linux-x64; test -d $n/lib/node_modules/npm; test -d tools/npm-12.2.2-linux-x64; \
  rm -rf $n/lib/node_modules/npm $n/bin/npm $n/bin/npx tools/npm-12.2.2-linux-x64 /usr/local/bin/npm /usr/local/bin/npx; \
  test -d plugins/platforms/photon/sidecar/node_modules; rm -rf plugins/platforms/photon/sidecar/node_modules; \
  p=$(echo /opt/hermes/tools/python-3.14.*-linux-x64/bin/python3); $p -m pip install --no-cache-dir --no-compile --upgrade pip==26.3.1; $p -m pip --version; \
  echo 'pypdf==7.2.0 --hash=sha256:5edb9b033dd55cecead9303370e6854c1a3b979669bde1c46024cde0228405b1' > /tmp/s/req; \
  $(echo tools/uv-*/uv) pip install --no-cache --python $py --no-deps --require-hashes -r /tmp/s/req; \
  $py /tmp/s/pdf-smoke.py > /tmp/pdf-after; cat /tmp/pdf-after; \
  [ "$(head -1 /tmp/pdf-before)" = "pypdf 6.21.4" ]; [ "$(head -1 /tmp/pdf-after)" = "pypdf 7.2.0" ]; \
  tail -n +2 /tmp/pdf-before > /tmp/s/a; tail -n +2 /tmp/pdf-after > /tmp/s/b; diff /tmp/s/a /tmp/s/b; echo "PDF scripts: same results with both versions"; \
  u=tools/uv-0.13.5-linux-x64; test -x $u/uv; mkdir /tmp/uv; $py -c "import tarfile;tarfile.open('/tmp/uv.tgz').extractall('/tmp/uv',filter='data')"; \
  for b in uv uvx; do install -m 0755 -o root -g root /tmp/uv/uv-x86_64-unknown-linux-gnu/$b $u/$b; done; $u/uv --version | grep -F 'uv 0.14.0 '; \
  $u/uv pip freeze --python $py | wc -l; $u/uv venv -q /tmp/uvt; $u/uv pip install -q --no-cache --python /tmp/uvt/bin/python certifi; rm -rf /tmp/uv /tmp/uv.tgz /tmp/uvt; \
  $py /tmp/s/facts.py record node python uv; $py /tmp/s/facts.py check node python uv; \
  tools/node-26.12.1-linux-x64/bin/node -v; .venv/bin/hermes --version; \
  rm -rf /tmp/s /tmp/pdf-before /tmp/pdf-after
