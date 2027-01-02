# The Longhorn web page's image with SUSE's SQLite update. Trivy doesn't report it
# yet, so the osPatch step before this one leaves it out. Nothing else may change.
ARG BASE
FROM ${BASE}
USER 0
RUN set -eu; rpm -qa | sort > /tmp/before; \
    zypper -n refresh SLE_BCI; zypper -n update --no-recommends --repo SLE_BCI libsqlite3-0; \
    rpm -qa | sort > /tmp/after; diff /tmp/before /tmp/after > /tmp/d || true; cat /tmp/d; \
    [ "$(grep -c '^[<>]' /tmp/d)" = 2 ] && [ "$(grep -c '^[<>] libsqlite3-0-' /tmp/d)" = 2 ]; \
    nginx -v; ! ldd "$(command -v nginx)" | grep 'not found'; \
    zypper clean -a >/dev/null; rm -rf /tmp/before /tmp/after /tmp/d /var/log/zypper.log /var/log/zypp /var/cache/zypp
USER 499
