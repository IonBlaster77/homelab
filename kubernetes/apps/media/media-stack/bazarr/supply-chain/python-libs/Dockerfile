# Bazarr ships its Python libraries in /app/bazarr/bin/libs. Three have security
# fixes in the same major version. soupsieve (web page searching, used by
# beautifulsoup4 4.15, which accepts any version) goes from 2.10 to 4: its fixes
# are in new majors only, and check-select.py must give the same output with
# both. pip runs in a throwaway stage.
ARG BASE=registry.jupitertech.net/ghcr/linuxserver/bazarr:v1.6.3-ls379@sha256:492fc7168d647b0e01d4b1ebe4189f5d860aa67f58672cb91ea92bfd450831d9
FROM ${BASE} AS libs
RUN /lsiopy/bin/pip install --no-cache-dir --no-deps --no-compile --only-binary :all: --target /new dnspython==2.9.2 oauthlib==4.0.1 semver==3.1.3 soupsieve==4.1.6 && rm -rf /new/bin
FROM ${BASE} AS before
RUN --mount=type=bind,source=check-select.py,target=/tmp/check-select.py PYTHONDONTWRITEBYTECODE=1 /lsiopy/bin/python3 /tmp/check-select.py > /before.txt && wc /before.txt
FROM ${BASE}
RUN set -eu; cd /app/bazarr/bin/libs; ls -d dns oauthlib semver soupsieve; rm -rf dns oauthlib semver soupsieve soupsieve-*.dist-info dnspython-*.dist-info oauthlib-*.dist-info semver-*.dist-info
COPY --from=libs /new/ /app/bazarr/bin/libs/
RUN cd /app/bazarr/bin/libs && PYTHONPATH=. PYTHONDONTWRITEBYTECODE=1 /lsiopy/bin/python3 -c "import dns.resolver, dns.version, oauthlib.oauth1, oauthlib.oauth2, semver; print(dns.version.version, oauthlib.__version__, semver.__version__)"
RUN --mount=type=bind,source=check-select.py,target=/tmp/check-select.py --mount=type=bind,from=before,source=/before.txt,target=/tmp/before.txt set -eu; \
    PYTHONDONTWRITEBYTECODE=1 /lsiopy/bin/python3 /tmp/check-select.py > /tmp/after.txt; diff /tmp/before.txt /tmp/after.txt; echo "selector output identical"; rm /tmp/after.txt
