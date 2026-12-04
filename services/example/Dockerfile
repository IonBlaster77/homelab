# Canonical layout example and build-pipeline smoke test.
#
# Real services live alongside this as services/<name>/, each with its own
# Dockerfile, and are built by the `build-image` WorkflowTemplate in the
# argo-builds namespace (kubernetes/platform/system/argo-workflows/).
#
# Kept deliberately trivial so it always builds: it exists to prove the
# pipeline works, not to do anything useful.
FROM alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
RUN echo "homelab build pipeline smoke test" > /smoke
CMD ["cat", "/smoke"]
