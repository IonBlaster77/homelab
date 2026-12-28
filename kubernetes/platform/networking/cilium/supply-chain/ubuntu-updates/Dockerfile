# Cilium's images with Ubuntu's security updates for the packages in update.sh.
# Cilium's own programs stay exactly as they are: update.sh fails the build if
# they, the set of packages, links or a program's output change.
# Used by ../cilium.patch.yaml and ../cilium-envoy.patch.yaml.
ARG BASE
FROM ${BASE}
RUN --mount=type=bind,source=update.sh,target=/mnt/update.sh bash /mnt/update.sh
