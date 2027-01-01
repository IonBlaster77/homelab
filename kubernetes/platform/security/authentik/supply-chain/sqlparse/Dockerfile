# authentik with sqlparse updated. It is pure Python, used by Django to format
# SQL; the build checks that both versions give the same results.
ARG BASE=registry.jupitertech.net/ghcr/goauthentik/server:2026.11.1@sha256:14657b22a2a406c7f33bf4884c6bef5ae69ac328fd9e8df183adccd9b28f1c9d
FROM ${BASE}
USER root
COPY smoke.py /tmp/s/
RUN set -eu; py=/ak-root/.venv/bin/python; cd /tmp/s; $py smoke.py 0.6.0 > a; \
  echo 'sqlparse==0.6.1 --hash=sha256:3be5a72d04c873d690d7c6dedd33d6fae2ef82759881ceec02fc2efd0cba564f' > req; \
  uv pip install --no-cache --python $py --no-deps --require-hashes --compile-bytecode -r req; \
  $py smoke.py 0.6.1 > b; diff a b; cat b; cd /; rm -rf /tmp/s
USER 1000
