# CabinetFlow Software Factory — isolated orchestrator image (Hostinger VPS).
# Build from the repository root (.dockerignore keeps every .env out of the image):
#   docker build -f software-factory/docker/Dockerfile \
#     --build-arg SF_COMMIT=$(git rev-parse --short HEAD) -t cabinetflow-factory .
FROM node:20-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

# Unprivileged user; no docker socket, no host mounts except named volumes.
RUN useradd --create-home --uid 10001 factory
WORKDIR /opt/factory
COPY --chown=factory:factory . .
RUN npm ci --ignore-scripts \
 && chown -R factory:factory /opt/factory

ARG SF_COMMIT=unknown
USER factory
ENV NODE_ENV=production \
    SF_DATA_DIR=/data \
    SF_COMMIT=${SF_COMMIT}
VOLUME ["/data"]

ENTRYPOINT ["/usr/bin/tini", "--", "/opt/factory/software-factory/docker/entrypoint.sh"]
CMD ["run", "--scheduled"]
