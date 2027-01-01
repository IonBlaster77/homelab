# YamlDotNet 18.1.1 -> 18.1.2 (CVE-2026-142212), docs/projects/image-patching.md.
# Upstream ships the unmodified NuGet file; this is the fixed release's, from the
# pinned package. Same assembly version (18.0.0.0), so nothing else changes. The
# .deps.json files record the version (that is what scanners read).
ARG BASE=registry.jupitertech.net/ghcr/linuxserver/prowlarr:3.2.1.5871-ls175@sha256:1e7ebf860496bf38d1fd2886a8589ec13b833f56f41e5a02f2ced826292673ae
FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS lib
ADD --checksum=sha256:96eaebf79675b8a13e6c4add85e1fa1e327adae950aceedcc008fd46d70d33cf https://api.nuget.org/v3-flatcontainer/yamldotnet/18.1.2/yamldotnet.18.1.2.nupkg /y.zip
RUN mkdir /y && unzip -q /y.zip lib/net10.0/YamlDotNet.dll -d /y

FROM ${BASE}
COPY --from=lib --chown=1001:1001 --chmod=0644 /y/lib/net10.0/YamlDotNet.dll /tmp/YamlDotNet.dll
# The package hash is only informational: emptied, as it belongs to 18.1.1.
RUN set -eu; cd /app/prowlarr/bin; \
    echo "3316b41a0d2717b593774ff04fc0a42e538bef8e3dbd7b15d22c174a1037481b  YamlDotNet.dll" | sha256sum -c -; \
    mv /tmp/YamlDotNet.dll YamlDotNet.dll; \
    f=$(grep -l 'YamlDotNet/18\.1\.1' *.deps.json); test "$(echo "$f" | wc -l)" = 6; \
    sed -i -e '/"YamlDotNet\/18\.1\.1": {/,/}/s/"sha512": "[^"]*"/"sha512": ""/' \
      -e '/[Yy]aml[Dd]ot[Nn]et/s/18\.1\.1/18.1.2/g' -e 's/"fileVersion": "18\.1\.1\.0"/"fileVersion": "18.1.2.0"/' $f; \
    chown 1001:1001 $f; ! grep -n '18\.1\.1' $f
