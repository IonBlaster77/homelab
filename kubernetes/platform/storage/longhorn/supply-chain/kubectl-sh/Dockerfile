# kubectl plus a shell, for the Longhorn PostSync hook
# (job-enable-recurring-jobs.yaml). Built with the build-image WorkflowTemplate.
#
# Replaces alpine/k8s (a toolbox with ~10 Go tools the hook never runs: helm,
# krew, eksctl, ...) and rancher/kubectl (no release since 1.36.2). Together
# they carried ~200 fixable Critical/High findings for one kubectl call each.
#
# kubectl matches the cluster's Kubernetes minor version. Both images pinned.
FROM registry.jupitertech.net/k8s/kubectl:v1.36.8@sha256:77966e0fd3e051675279e947dd669df39ed9875f46ca4a0320a99e0d20c5f7e3 AS kubectl
FROM registry.jupitertech.net/dockerhub/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk upgrade --no-cache
COPY --from=kubectl /bin/kubectl /usr/local/bin/kubectl
RUN kubectl version --client
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/kubectl"]
