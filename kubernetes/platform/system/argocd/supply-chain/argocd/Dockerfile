# The Argo CD image with its five Go programs fixed (argocd.patch.yaml):
# argocd, helm, kustomize and git-lfs rebuilt at the same versions (build.sh),
# pebble removed: Ubuntu's base image ships it as an optional service manager;
# Argo CD starts with tini and never runs it.
ARG BASE=registry.jupitertech.net/quay/argoproj/argocd:v3.6.7@sha256:a7a33ec4006a976e962585ba7333777e5c065ba92e7860b4d5f8a91f6e826910
FROM ${BASE} AS upstream

FROM registry.jupitertech.net/dockerhub/library/golang:1.27.5@sha256:6db9523eb7ed8157357b9730693b4f860d7b087b22b3beda68c31f222a90f3c4 AS go
COPY --from=upstream /usr/local/bin/argocd /usr/local/bin/helm /usr/local/bin/kustomize /usr/local/bin/git-lfs /up/
COPY build.sh /build.sh

FROM go AS helm
COPY --from=registry.jupitertech.net/dockerhub/library/golang:1.27.4@sha256:6c84d962396dfb090cedb41e7ec9e9f979888641bb159a317a2bcb11c4f99bd5 /usr/local/go /go-old
RUN bash /build.sh helm

FROM go AS kustomize
COPY --from=registry.jupitertech.net/dockerhub/library/golang:1.27.1@sha256:162be5298a40ed317005c8339c6de4d10d3eef336d66dc8e9259b03ab9d3a6d2 /usr/local/go /go-old
RUN bash /build.sh kustomize

FROM go AS git-lfs
COPY --from=registry.jupitertech.net/dockerhub/library/golang:1.27.3@sha256:e519d3b0a5b285e5aa53ab9eef02bc6bbb9cb04608389b743a136a9ce75f0d1e /usr/local/go /go-old
RUN ALLOW_DIFFERENT=1 bash /build.sh git-lfs

# The web page, embedded in argocd
FROM registry.jupitertech.net/dockerhub/library/node:24.17.0@sha256:032e78d7e54e352129831743737e3a83171d9cc5b5896f411649c597ce0b11ea AS ui
RUN git -c advice.detachedHead=false clone -q --depth 1 --branch v3.6.7 https://github.com/argoproj/argo-cd.git /repo && test "$(git -C /repo rev-parse HEAD)" = 803c55c4f03d8800ec228b9c24dd302c23df2ec1 && mv /repo/ui /src
WORKDIR /src
RUN npm install -g corepack@0.34.6 && corepack enable && pnpm install --frozen-lockfile
RUN ARGO_VERSION=latest NODE_ENV=production NODE_ONLINE_ENV=online NODE_OPTIONS=--max_old_space_size=8192 pnpm build

FROM go AS argocd
COPY --from=ui /src/dist/app /ui
COPY --from=helm /out/helm /usr/local/bin/
COPY --from=kustomize /out/kustomize /usr/local/bin/
RUN ALLOW_DIFFERENT=1 bash /build.sh argocd

FROM ${BASE}
USER root
RUN ! dpkg -S /usr/bin/pebble && rm /usr/bin/pebble
COPY --from=argocd --chmod=0755 /out/argocd /usr/local/bin/argocd
COPY --from=helm --chmod=0755 /out/helm /usr/local/bin/helm
COPY --from=kustomize --chmod=0755 /out/kustomize /usr/local/bin/kustomize
COPY --from=git-lfs --chmod=0755 /out/git-lfs /usr/local/bin/git-lfs
USER 999
RUN argocd version --client && helm version && kustomize version && git lfs version
