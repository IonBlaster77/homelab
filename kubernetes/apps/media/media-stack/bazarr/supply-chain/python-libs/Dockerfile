# Bazarr ships its Python libraries in /app/bazarr/bin/libs. Three have security
# fixes in the same major version. pip runs in a throwaway stage.
ARG BASE=registry.jupitertech.net/ghcr/linuxserver/bazarr:v1.6.3-ls378@sha256:80949d78aac6b9b1fb7a242b480e74b0370a80be966fc14bdd2133ecd93098fa
FROM ${BASE} AS libs
RUN /lsiopy/bin/pip install --no-cache-dir --no-deps --no-compile --only-binary :all: --target /new dnspython==2.9.2 oauthlib==4.0.1 semver==3.1.3 && rm -rf /new/bin
FROM ${BASE}
RUN set -eu; cd /app/bazarr/bin/libs; ls -d dns oauthlib semver; rm -rf dns oauthlib semver dnspython-*.dist-info oauthlib-*.dist-info semver-*.dist-info
COPY --from=libs /new/ /app/bazarr/bin/libs/
RUN cd /app/bazarr/bin/libs && PYTHONPATH=. PYTHONDONTWRITEBYTECODE=1 /lsiopy/bin/python3 -c "import dns.resolver, dns.version, oauthlib.oauth1, oauthlib.oauth2, semver; print(dns.version.version, oauthlib.__version__, semver.__version__)"
