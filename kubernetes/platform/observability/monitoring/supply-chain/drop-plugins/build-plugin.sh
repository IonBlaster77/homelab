#!/bin/sh
# build-plugin.sh <asis|patched> <plugin id> <version> <commit> <build time, ms>
# Builds one data source plugin the way Grafana's own CI does (paths, flags and
# time are the ones recorded in the published binary), so `asis` must come out
# byte-identical. `patched`: newer Go (this stage's image), x/net and OpenTelemetry.
set -eu
mode=$1 id=$2 version=$3 commit=$4 time=$5
r=grafana-$id-datasource
export GOTOOLCHAIN=local GOFLAGS= CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOFIPS140=v1.26.0
export GOMODCACHE=/home/ubuntu/go/pkg/mod GOPATH=/home/ubuntu/go
root=/opt/hostedtoolcache/go/1.27.3/x64
mkdir -p "$(dirname $root)"; [ -d $root ] || cp -a /usr/local/go $root
export PATH=$root/bin:$PATH GOROOT=$root
d=/opt/actions-runner/_work/$r/$r; mkdir -p "$d" /out; cd "$d"
git init -q .; git fetch -q --no-tags --filter=blob:none "https://github.com/grafana/$r.git" "$commit"; git checkout -q FETCH_HEAD
vcs=
if [ "$mode" = patched ]; then
  go get golang.org/x/net@v0.64.0
  # OpenTelemetry exporters: CVE-2026-162186, -162188 and -162195
  go get go.opentelemetry.io/otel@v1.48.0 \
    go.opentelemetry.io/otel/trace@v1.48.0 \
    go.opentelemetry.io/otel/sdk@v1.48.0 \
    go.opentelemetry.io/otel/metric@v1.48.0 \
    go.opentelemetry.io/otel/sdk/metric@v1.48.0 \
    go.opentelemetry.io/otel/log@v1.48.0 \
    go.opentelemetry.io/otel/sdk/log@v1.48.0 \
    go.opentelemetry.io/otel/exporters/otlp/otlptrace@v1.48.0 \
    go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc@v1.48.0 \
    go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp@v1.48.0 \
    go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetricgrpc@v1.48.0 \
    go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp@v1.48.0 \
    go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploggrpc@v0.24.0 \
    go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp@v0.24.0
  go mod tidy; go mod verify; git --no-pager diff --stat; vcs=-buildvcs=false
fi
go build -o "/out/$id" $vcs -tags arrow_json_stdlib -ldflags "-w -s -extldflags \"-static\" -X 'github.com/grafana/grafana-plugin-sdk-go/build/buildinfo.buildInfoJSON={\"time\":$time,\"pluginID\":\"$id\",\"version\":\"$version\"}' -X 'main.pluginID=$id' -X 'main.version=$version'" ./pkg
go version -m "/out/$id" | grep -E "go1\.|golang.org/x/net|vcs|mod" || true
go test ./pkg/... > "/out/$id.log" 2>&1 || true
grep -E '^FAIL[[:space:]]+[a-z]' "/out/$id.log" | awk '{print $2}' | sort -u > "/out/$id.failed"
echo "$mode $id: $(grep -c '^ok' "/out/$id.log") test packages ok, failed: $(tr '\n' ' ' < "/out/$id.failed")"
