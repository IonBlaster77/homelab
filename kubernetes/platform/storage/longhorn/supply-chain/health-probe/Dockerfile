# Longhorn's health-check tool (grpc_health_probe), newer: upstream's own release,
# the same file their build downloads, pinned by checksum. 0.4.65 clears the
# golang.org/x/net findings. Nothing else in the image changes.
# Used by ../longhorn-engine.patch.yaml and ../longhorn-instance-manager.patch.yaml.
ARG BASE
FROM ${BASE}
ADD --checksum=sha256:8ead5bb481af9ae94f809dca53b1f3eed3e5ffd43d7193eb80cc9a01bc9f21cc --chmod=0755 \
  https://github.com/grpc-ecosystem/grpc-health-probe/releases/download/v0.4.65/grpc_health_probe-linux-amd64 /tmp/probe
# The old and the new one must take the same options and fail the same way when
# nothing listens: Longhorn's probes depend on both.
RUN set -eu; old=/usr/local/bin/grpc_health_probe; new=/tmp/probe; t=$(mktemp -d); \
  for p in old new; do eval "b=\$$p"; \
    { "$b" -help 2>&1 || true; } | sed 's#^Usage of .*#Usage#' > $t/$p.help; \
    rc=0; "$b" -addr=127.0.0.1:9 -connect-timeout=2s > /dev/null 2>&1 || rc=$?; echo "$rc" > $t/$p.rc; \
    echo "$p: $("$b" -version 2>&1 | head -1), exit code with nothing listening: $rc"; done; \
  [ "$(wc -l < $t/old.help)" -gt 5 ]; [ "$(cat $t/old.rc)" != 0 ]; \
  diff $t/old.help $t/new.help; diff $t/old.rc $t/new.rc; \
  "$new" -version 2>&1 | grep -F 0.4.65; \
  [ "$(stat -c '%a %u %g' $old)" = "$(stat -c '%a %u %g' $new)" ] || { stat -c '%a %u %g %n' $old $new; exit 1; }; \
  mv $new $old; rm -rf $t
