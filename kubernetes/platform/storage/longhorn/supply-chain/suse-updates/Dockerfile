# Upstream's Longhorn image with SUSE's security updates for the packages in
# update.sh. Longhorn's own programs stay exactly as they are: update.sh fails
# the build if they, the set of packages or a package's vendor change.
# Used by ../longhorn-manager.patch.yaml, ../longhorn-share-manager.patch.yaml,
# ../longhorn-engine.patch.yaml and ../longhorn-instance-manager.patch.yaml.
ARG BASE
FROM ${BASE}
RUN --mount=type=bind,source=update.sh,target=/mnt/update.sh bash /mnt/update.sh
