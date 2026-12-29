# Six PHP libraries that Nextcloud bundles (3rdparty/), updated to the fixed patch
# releases (docs/projects/image-patching.md). Same major and minor versions.
# swap.php replaces the files and Composer's lists of them; check.php must print
# the same before and after.
# Left: web-auth/webauthn-lib 4 -> 5 (one low finding): a new major version.
# Nextcloud runs from its volume, not from the image: the before-starting hook in
# values.yaml copies 3rdparty/ there when it differs. Its own file check
# (occ integrity:check-core) then lists these files as changed; that is expected.
ARG BASE=registry.jupitertech.net/dockerhub/library/nextcloud:35.0.4-fpm-alpine@sha256:7482c7fdea7301b0b48b52a954a9bde5c88870118a6d7ac83993c23af8671cec
FROM scratch AS libs
ADD https://github.com/guzzle/guzzle.git#bdc7ec11652ca3b67ad5f58cd1c04254f37e6382 /guzzlehttp/guzzle/7.17.1
ADD https://github.com/symfony/dom-crawler.git#e5c8865f1f88dac3708e16584d685333d3f6d58a /symfony/dom-crawler/v7.4.27
ADD https://github.com/symfony/http-foundation.git#fd087d43a4f723090e3675bb20bed43bd0e9c702 /symfony/http-foundation/v7.4.27
ADD https://github.com/symfony/mailer.git#e3d9a05f226a1359a1b711f5dd886572b058e5e5 /symfony/mailer/v7.4.27
ADD https://github.com/symfony/mime.git#002f430e3b99a6295979f32ea5b9c735d77ebcb9 /symfony/mime/v7.4.27
ADD https://github.com/symfony/routing.git#1b8490f3a9d11ca0d612ec0d2598c9695a25d3f1 /symfony/routing/v6.4.53

FROM ${BASE}
RUN --mount=type=bind,from=libs,target=/new --mount=type=bind,source=swap.php,target=/swap.php --mount=type=bind,source=check.php,target=/check.php set -eu; \
    php /check.php > /tmp/before; php /swap.php; php /check.php > /tmp/after; \
    cat /tmp/after; cmp /tmp/before /tmp/after; echo "same results with both versions"; rm /tmp/before /tmp/after
