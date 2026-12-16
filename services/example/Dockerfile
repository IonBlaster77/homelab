# Canonical layout example and build-pipeline smoke test.
#
# Real services live alongside this as services/<name>/, each with its own
# Dockerfile, and are built by the `build-image` WorkflowTemplate in the
# argo-builds namespace (kubernetes/platform/system/argo-workflows/).
#
# Kept deliberately trivial so it always builds: it exists to prove the
# pipeline works, not to do anything useful.
FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN echo "homelab build pipeline smoke test" > /smoke
CMD ["cat", "/smoke"]
