# kubectl alone on a static base: upstream's image also holds go-runner and
# kube-log-runner, older Go programs nothing here runs. kubectl comes from
# ../kubectl.patch.yaml (patch-go). The last step of its recipe
# (scripts/ops/patch-go.sh).
ARG BASE
FROM ${BASE} AS kubectl
FROM registry.jupitertech.net/gcr/distroless/static-debian13:latest@sha256:4c2cd1dee442c9a99924a378c7c126fac8fef14771579ef567c3f2bdd7a5122a
COPY --from=kubectl /bin/kubectl /bin/kubectl
RUN ["/bin/kubectl", "version", "--client"]
USER 0
ENTRYPOINT ["/bin/kubectl"]
