# The rebuilt program (../matrix-alertmanager-receiver.patch.yaml, patch-go) on
# the current release of upstream's own base image, which has the libc6 fixes.
# Same layout as upstream's Dockerfile. Built with the build-image WorkflowTemplate.
FROM registry.jupitertech.net/homelab/patched/matrix-alertmanager-receiver:2026.12.23-go-patched.20261226@sha256:cafb0eaf44e01e2dc8e4e58a5de365fcc667106918d810adcaf95aa346ef1620 AS go
FROM registry.jupitertech.net/gcr/distroless/base-debian13:latest@sha256:923cd61432dc06a56a66d41059814c462411d341c2e5aec92f3f281667a6dd69
COPY --from=go /matrix-alertmanager-receiver /matrix-alertmanager-receiver
USER nonroot:nonroot
ENTRYPOINT ["/matrix-alertmanager-receiver"]
