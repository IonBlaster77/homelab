# Drops Grafana's bundled data source plugins that this lab doesn't use
# (docs/projects/image-patching.md). Built with the build-image
# WorkflowTemplate or on GitHub; not deployed on its own.
#
# Grafana's own binary is clean, but each bundled data source is a separate Go
# program built with an older Go: 85 fixable Critical/High in all. Only
# Prometheus and Loki are used (Alertmanager is built in, not a plugin;
# checked in Grafana's data_source table 2026-12-25). canvas and elasticsearch
# have no findings and stay. To use one of the removed data sources, take it
# off this list and rebuild.
#
# Prometheus and Loki were built with the same old Go and x/net, and Grafana has
# no newer build with the fixes (checked 2026-12-27: 13.4.0 and 13.2.7 too), so
# those two programs are rebuilt here from their own source, same versions
# (build-plugin.sh). The build first reproduces Grafana's published files byte for
# byte, then stops if a test fails only in the patched build.
# A rebuilt program no longer matches the plugin's signature file, so that file
# goes and ../../values.yaml allows exactly these two (allow_loading_unsigned_plugins).
#
# The image is distroless (no shell), so a static busybox is mounted for the
# RUN step only.
ARG BASE=registry.jupitertech.net/dockerhub/grafana/grafana:13.4.1-distroless@sha256:f7c88e29d25c4fa73c4fdce494830fa7141a7ade75d1afcb03df277590eddf4c
ARG BUSYBOX=registry.jupitertech.net/dockerhub/library/busybox:1.37.0-musl@sha256:f6a95d611e0a8780fabdb2aec43e31275b2720dfefa3e41b16835bfc42454478
FROM ${BUSYBOX} AS bb

FROM registry.jupitertech.net/dockerhub/library/golang:1.27.3@sha256:e519d3b0a5b285e5aa53ab9eef02bc6bbb9cb04608389b743a136a9ce75f0d1e AS asis
COPY build-plugin.sh /
RUN sh /build-plugin.sh asis prometheus 13.3.2 6448787d9fd564f5b8c7b257185d68b5a16bb846 1796244242600
RUN sh /build-plugin.sh asis loki 13.2.6 1f717058817bc8f1e959135d08980ed31540fc77 1796403335790
RUN cd /out && sha256sum prometheus loki && printf '%s\n' \
    "a105dbde92e14793077cc9083499809a4243c5decf82f3877e3b1004f39a1c6d  prometheus" \
    "45c804cb8bcd2ed2573a67d3dac18c724cb16fb8c94b20233beed099df37c5ca  loki" | sha256sum -c

FROM registry.jupitertech.net/dockerhub/library/golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS patched
COPY build-plugin.sh /
RUN sh /build-plugin.sh patched prometheus 13.3.2 6448787d9fd564f5b8c7b257185d68b5a16bb846 1796244242600
RUN sh /build-plugin.sh patched loki 13.2.6 1f717058817bc8f1e959135d08980ed31540fc77 1796403335790
COPY --from=asis /out/ /asis/
RUN for p in prometheus loki; do n=$(comm -13 /asis/$p.failed /out/$p.failed); [ -z "$n" ] || { echo "fails only when patched: $n"; tail -50 /out/$p.log; exit 1; }; done

FROM ${BASE}
USER 0
RUN --mount=type=bind,from=bb,source=/bin/busybox,target=/.bb/busybox ["/.bb/busybox", "sh", "-euc", "B=/.bb/busybox; cd /usr/share/grafana/data/plugins-bundled; for p in cloudwatch grafana-azure-monitor-datasource grafana-postgresql-datasource grafana-pyroscope-datasource influxdb jaeger mssql mysql opentsdb stackdriver tempo zipkin; do $B test -d $p; $B rm -rf $p; done; $B rm prometheus/MANIFEST.txt loki/MANIFEST.txt; $B test -f prometheus/gpx_grafana-prometheus-datasource_linux_amd64; $B test -f loki/gpx_grafana-loki-datasource_linux_amd64; $B ls"]
COPY --from=patched --chmod=755 /out/prometheus /usr/share/grafana/data/plugins-bundled/prometheus/gpx_grafana-prometheus-datasource_linux_amd64
COPY --from=patched --chmod=755 /out/loki /usr/share/grafana/data/plugins-bundled/loki/gpx_grafana-loki-datasource_linux_amd64
USER 472
