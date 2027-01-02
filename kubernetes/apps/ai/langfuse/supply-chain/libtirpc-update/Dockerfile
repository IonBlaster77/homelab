# ClickHouse's image with Ubuntu's libtirpc update (USN-9941-1). Trivy doesn't
# report it yet, so the osPatch step before this one leaves it out. Nothing else
# may change.
ARG BASE
FROM ${BASE}
RUN set -eu; export DEBIAN_FRONTEND=noninteractive; dpkg-query -W > /tmp/before; \
    apt-get update -qq; apt-get install -y -qq --only-upgrade --no-install-recommends --no-remove libtirpc3 libtirpc-common; \
    dpkg-query -W > /tmp/after; diff /tmp/before /tmp/after > /tmp/d || true; cat /tmp/d; \
    [ "$(grep -c '^[<>]' /tmp/d)" = 4 ] && [ "$(grep -c '^[<>] libtirpc' /tmp/d)" = 4 ]; \
    clickhouse local -q 'select version()'; \
    rm -rf /tmp/before /tmp/after /tmp/d /var/lib/apt/lists/* /var/cache/apt/* /var/log/apt /var/log/dpkg.log /var/cache/ldconfig/aux-cache
