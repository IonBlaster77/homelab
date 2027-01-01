# Hermes' web page with its system pip updated. Nothing else changes: the page's
# own packages live in /app/venv, which is made when the pod starts (with uv).
ARG BASE=registry.jupitertech.net/ghcr/nesquena/hermes-webui:0.52.808@sha256:ffb8a0e6a3c9c7d5897b347ad80c7b0c8ccba53c925ca6476d4e53fb2a892365
FROM ${BASE}
RUN set -eu; python3 -m pip list --format=freeze | grep -v '^pip==' > /tmp/before || true; \
  echo 'pip==26.3.1 --hash=sha256:5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb' > /tmp/req; \
  python3 -m pip install --no-cache-dir --no-compile --root-user-action=ignore --require-hashes -r /tmp/req; \
  python3 -m pip --version | grep -F 'pip 26.3.1 '; python3 -m pip list --format=freeze | grep -v '^pip==' > /tmp/after || true; \
  diff /tmp/before /tmp/after; uv --version; bash -n /hermeswebui_init.bash; test -f /apptoo/server.py; \
  rm -f /tmp/before /tmp/after /tmp/req
