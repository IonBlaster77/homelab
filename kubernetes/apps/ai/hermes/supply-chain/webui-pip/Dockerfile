# Hermes' web page without the system pip, which nothing uses: when the pod
# starts, uv makes /app/venv and installs the page's packages and its own pip
# there. (Updating pip instead adds a false alarm: setuptools 70.3.0, only a
# mention in the newer pip's parts list.) `python3 -m ensurepip` brings it back.
ARG BASE=registry.jupitertech.net/ghcr/nesquena/hermes-webui:0.52.808@sha256:ffb8a0e6a3c9c7d5897b347ad80c7b0c8ccba53c925ca6476d4e53fb2a892365
FROM ${BASE}
RUN set -eu; python3 -m pip uninstall -y --root-user-action=ignore pip; rm -f /usr/local/bin/pip /usr/local/bin/pip3*; \
  ! python3 -m pip --version 2>/dev/null; test -z "$(ls /usr/local/lib/python3.12/site-packages | grep -v '^README')"; \
  bash -n /hermeswebui_init.bash; test -f /apptoo/server.py; \
  uv venv -q /tmp/v; VIRTUAL_ENV=/tmp/v uv pip install -q --no-cache -r /apptoo/requirements.txt; VIRTUAL_ENV=/tmp/v uv pip install -q --no-cache -U pip setuptools; \
  /tmp/v/bin/python -m pip --version; /tmp/v/bin/python -m py_compile /apptoo/server.py; rm -rf /tmp/v
