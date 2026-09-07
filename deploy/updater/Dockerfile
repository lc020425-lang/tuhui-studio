# No host software is installed. This trusted helper alone receives Docker authority.
ARG NODE_IMAGE=node:22-bookworm-slim
ARG DOCKER_CLI_IMAGE=docker:28-cli
FROM ${DOCKER_CLI_IMAGE} AS cli
FROM ${NODE_IMAGE}
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /updater
COPY deploy/updater/*.cjs ./
COPY deploy/setup.cjs /installer/setup.cjs
COPY deploy/compose.release.yaml /installer/compose.release.yaml
COPY deploy/updater/*.cjs /installer/updater/
COPY deploy/commands/*.cjs /installer/commands/
USER root
EXPOSE 8090
CMD ["node", "main.cjs"]
