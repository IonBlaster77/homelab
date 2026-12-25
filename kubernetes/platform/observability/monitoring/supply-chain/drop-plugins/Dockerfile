# Drops Grafana's bundled data source plugins that this lab doesn't use
# (docs/projects/image-patching.md). Built with the build-image
# WorkflowTemplate; not deployed on its own.
#
# Grafana's own binary is clean, but each bundled data source is a separate Go
# program built with an older Go: 85 fixable Critical/High in all. Only
# Prometheus and Loki are used (Alertmanager is built in, not a plugin;
# checked in Grafana's data_source table 2026-12-25). canvas and elasticsearch
# have no findings and stay. To use one of the removed data sources, take it
# off this list and rebuild.
#
# The image is distroless (no shell), so a static busybox is mounted for the
# RUN step only.
#
# FROM: upstream, pinned by digest.
ARG BUSYBOX=registry.jupitertech.net/dockerhub/library/busybox:1.37.0-musl@sha256:f6a95d611e0a8780fabdb2aec43e31275b2720dfefa3e41b16835bfc42454478
FROM ${BUSYBOX} AS bb
FROM registry.jupitertech.net/dockerhub/grafana/grafana:13.4.1-distroless@sha256:f7c88e29d25c4fa73c4fdce494830fa7141a7ade75d1afcb03df277590eddf4c
USER 0
RUN --mount=type=bind,from=bb,source=/bin/busybox,target=/.bb/busybox ["/.bb/busybox", "sh", "-euc", "B=/.bb/busybox; cd /usr/share/grafana/data/plugins-bundled; for p in cloudwatch grafana-azure-monitor-datasource grafana-postgresql-datasource grafana-pyroscope-datasource influxdb jaeger mssql mysql opentsdb stackdriver tempo zipkin; do $B test -d $p; $B rm -rf $p; done; $B test -d prometheus; $B test -d loki; $B ls"]
USER 472
