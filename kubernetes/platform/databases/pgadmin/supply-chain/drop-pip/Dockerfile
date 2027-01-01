# Removes the system pip (it bundles old libraries). pgAdmin runs from /venv and
# never calls it.
ARG BASE=registry.jupitertech.net/dockerhub/dpage/pgadmin4:9.20@sha256:be5b963a2c81bef2aef121e88d0258842b9594f096d83eb95ab6b11f071e1077
FROM ${BASE}
USER root
RUN set -eu; python3 -c 'import pip; print(pip.__path__[0])'; d=$(python3 -c 'import pip, os; print(os.path.dirname(pip.__path__[0]))'); \
    rm -rf "$d"/pip "$d"/pip-*.dist-info /usr/bin/pip /usr/bin/pip3 /usr/bin/pip3.* /usr/local/bin/pip*; \
    ! python3 -c 'import pip' 2>/dev/null; /venv/bin/python3 -c 'import flask, psycopg, sqlite3; print(sqlite3.sqlite_version)'
USER 5050
