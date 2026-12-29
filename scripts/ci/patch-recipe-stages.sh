#!/usr/bin/env bash
#
# The build steps of a patched-image recipe, in the order they run, one per line.
# Each step builds on the image from the step before; the last one is `patched`.
#   osPatch      system packages (patch-image; `method: photon` = patch-photon)
#   build        a Dockerfile beside the recipe (ARG BASE)
#   goRebuild    Go programs from source (patch-go); goRebuild* sections with other
#                names follow, for images with programs from several projects
#   finish       a Dockerfile, as `build`, but after the Go programs
#
#   patch-recipe-stages.sh <recipe>
set -euo pipefail
keys=$(yq -r 'to_entries | .[] | select(.value | tag == "!!map") | .key' "$1")
for want in osPatch build 'goRebuild.*' finish; do grep -xE "$want" <<<"$keys" || true; done
