# Our rebuilt /recommender (../vpa-recommender.patch.yaml) on the current Debian 13 base:
# upstream's base has older certificates and time zones, and the patch tool can't
# update packages in an image this small. User, folder and command as upstream's.
ARG BASE
FROM ${BASE} AS program
FROM registry.jupitertech.net/gcr/distroless/static-debian13:latest@sha256:4c2cd1dee442c9a99924a378c7c126fac8fef14771579ef567c3f2bdd7a5122a
COPY --from=program /recommender /recommender
USER 65532
WORKDIR /home/nonroot
ENTRYPOINT ["/recommender"]
