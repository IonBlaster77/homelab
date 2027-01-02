# Drops gosu from the Synapse image (docs/projects/image-patching.md).
# Built with the build-image WorkflowTemplate; not deployed on its own.
#
# gosu is a small Go program that /start.py uses to step down from root. Its
# build (Go 1.24.4) carries ~30 fixable Critical/High findings. The ESS chart
# never runs /start.py: it runs "python3 -m synapse.app.homeserver" directly,
# as uid 10091, so nothing here calls gosu. An image without it only works
# started that way (or with a non-root user).
#
# pip goes too: nothing installs packages at run time, and its bundled
# libraries carry findings of their own.
#
# soupsieve 2.10 -> 4.1.6 (2 High, fixed only in new majors): used by
# beautifulsoup4 (link previews), which accepts any version. check-preview.py
# must give the same output with both.
#
# thrift 0.24.0 -> 0.25.0 (6 High, found by Grype, not by Trivy): only used to send
# traces to Jaeger, which is off here. check-thrift.py writes and reads back a trace.
# setuptools 83.0.0 -> 84.2.1 (1 Low, a Windows-only flaw): comes with the base image.
#
# BASE: the copa result (patch-image, OS packages); upstream when built alone.
ARG BASE=registry.jupitertech.net/ghcr/element-hq/synapse:v1.167.1@sha256:7349ce7195d8154b9aa1ba683cbae695d94b8eae172819bd3b372b94f2eb0550
FROM ${BASE} AS before
RUN --mount=type=bind,source=check-preview.py,target=/tmp/check-preview.py PYTHONDONTWRITEBYTECODE=1 python3 /tmp/check-preview.py > /before.txt && cat /before.txt

FROM ${BASE}
RUN --mount=type=bind,source=check-preview.py,target=/tmp/check-preview.py --mount=type=bind,source=check-thrift.py,target=/tmp/check-thrift.py --mount=type=bind,from=before,source=/before.txt,target=/tmp/before.txt set -eu; test -f /usr/sbin/gosu; rm /usr/sbin/gosu; \
    python3 -m pip install --no-cache-dir --no-deps --upgrade --root-user-action=ignore soupsieve==4.1.6 thrift==0.25.0 setuptools==84.2.1; \
    PYTHONDONTWRITEBYTECODE=1 python3 /tmp/check-thrift.py; \
    PYTHONDONTWRITEBYTECODE=1 python3 /tmp/check-preview.py > /tmp/after.txt; diff /tmp/before.txt /tmp/after.txt; echo "preview output identical"; rm /tmp/after.txt; \
    python3 -m pip uninstall -y --root-user-action=ignore pip; \
    python3 -c "import synapse.app.homeserver"
