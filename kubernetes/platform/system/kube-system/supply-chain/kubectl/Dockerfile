# kubectl alone on a static base: upstream's image also holds go-runner and
# kube-log-runner, older Go programs nothing here runs. kubectl comes from
# ../kubectl.patch.yaml (patch-go). Built with the build-image WorkflowTemplate.
FROM registry.jupitertech.net/homelab/patched/kubectl:v1.37.4-go-patched.20261226@sha256:295ed6d6bf0b5734d2f47a5a0897e603f259363164a8bfb06f9237ad7169db9c AS kubectl
FROM registry.jupitertech.net/gcr/distroless/static-debian13:latest@sha256:4c2cd1dee442c9a99924a378c7c126fac8fef14771579ef567c3f2bdd7a5122a
COPY --from=kubectl /bin/kubectl /bin/kubectl
RUN ["/bin/kubectl", "version", "--client"]
USER 0
ENTRYPOINT ["/bin/kubectl"]
