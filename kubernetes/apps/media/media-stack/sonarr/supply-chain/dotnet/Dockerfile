# Sonarr's bundled .NET libraries, docs/projects/image-patching.md:
#   .NET 6 runtime + ASP.NET Core 6.0.13 -> 6.0.36 (the last .NET 6)
#   SixLabors.ImageSharp 3.1.12 -> 3.2.1, System.Security.Cryptography.Pkcs
#   8.0.1 -> 8.0.2, System.Text.Json 6.0.10 -> 6.0.11
# Only files Sonarr's own manifest (Sonarr.deps.json) assigns to the runtime are
# replaced. Sonarr ships newer copies of some runtime files; overwriting one of
# those (System.Text.Encoding.CodePages 8.0) stopped it starting on 2026-12-22.
ARG BASE=registry.jupitertech.net/ghcr/linuxserver/sonarr:4.0.20.3014-ls329@sha256:44b06045a98bc1f237b9ffefc4b28dab64cb29305e4a2a94875ae93b5224e4cc
FROM ${BASE} AS app

FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS lib
ADD --checksum=sha256:87c4b31a429539c112d5f36266eb4f7423a829a27e6d1755b973b4456e96483f https://api.nuget.org/v3-flatcontainer/microsoft.netcore.app.runtime.linux-musl-x64/6.0.36/microsoft.netcore.app.runtime.linux-musl-x64.6.0.36.nupkg /pkg/netcore.zip
ADD --checksum=sha256:fc548f4ca7fdcb40ba8930f5691aef3c3c9098fa98c89a32150be1b4fa561484 https://api.nuget.org/v3-flatcontainer/microsoft.aspnetcore.app.runtime.linux-musl-x64/6.0.36/microsoft.aspnetcore.app.runtime.linux-musl-x64.6.0.36.nupkg /pkg/aspnetcore.zip
ADD --checksum=sha256:99ef3073ab60c5d53b1951bbae57579dd32656ead9fe79b0af622548a430be1a https://api.nuget.org/v3-flatcontainer/sixlabors.imagesharp/3.2.1/sixlabors.imagesharp.3.2.1.nupkg /pkg/imagesharp.zip
ADD --checksum=sha256:372b652ceb0c34a77eff65381ef2435b9bc93e8261216cf5de711fc7d9ea7200 https://api.nuget.org/v3-flatcontainer/system.security.cryptography.pkcs/8.0.2/system.security.cryptography.pkcs.8.0.2.nupkg /pkg/pkcs.zip
ADD --checksum=sha256:2ac80e53746f48dfca73e9b2e392b47ae6b8a3040f65aafcd4b545d8aceea5fd https://api.nuget.org/v3-flatcontainer/system.text.json/6.0.11/system.text.json.6.0.11.nupkg /pkg/textjson.zip
COPY --from=app /app/sonarr/bin /bin-old
COPY plan.sh /plan.sh
RUN apk add --no-cache jq unzip && sh -eu /plan.sh /pkg /bin-old /new

FROM app
COPY --from=lib /new /tmp/new
# Written in place, so owners and modes stay as upstream's.
RUN set -eu; cd /tmp/new; n=0; for f in *; do test -f "/app/sonarr/bin/$f"; cat "$f" > "/app/sonarr/bin/$f"; n=$((n+1)); done; echo "replaced $n files"; rm -rf /tmp/new
