
ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS backend-base
ARG DEBIAN_MIRROR=
ARG DEBIAN_SECURITY_MIRROR=
RUN if [ -n "${DEBIAN_SECURITY_MIRROR}" ]; then \
      sed -i "s|http://deb.debian.org/debian-security|${DEBIAN_SECURITY_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && if [ -n "${DEBIAN_MIRROR}" ]; then \
      sed -i "s|http://deb.debian.org/debian|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

FROM ${NODE_IMAGE} AS frontend-build
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM backend-base AS backend-build
WORKDIR /src/backend
COPY backend/package.json backend/package-lock.json ./
COPY backend/prisma ./prisma
RUN npm ci && npx prisma generate
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build \
    && npm prune --omit=dev \
    && npm cache clean --force

FROM backend-base AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 tini \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    BACKEND_HOST=0.0.0.0 \
    PORT=3001 \
    FRONTEND_PORT=3001 \
    FRONTEND_DIST_DIR=/app/frontend/dist \
    DATABASE_URL=file:/data/app.db \
    UPLOAD_DIR=/data/uploads \
    VIDEO_UPLOAD_DIR=/data/videos \
    LOG_DIR=/data/logs \
    AICAT_PYTHON_EXECUTABLE=/usr/bin/python3 \
    AICAT_JOB_ROOT=/tmp/ai-drawing-platform-aicat-jobs

WORKDIR /app/backend

COPY --from=backend-build /src/backend/node_modules ./node_modules
COPY --from=backend-build /src/backend/dist ./dist
COPY backend/package.json ./package.json
COPY backend/prisma ./prisma
COPY backend/python ./python
COPY --from=frontend-build /src/frontend/dist /app/frontend/dist
COPY docker/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
    && chmod 755 /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /data/uploads /data/videos /data/logs /tmp/ai-drawing-platform-aicat-jobs \
    && chown -R node:node /app /data /tmp/ai-drawing-platform-aicat-jobs

USER node
EXPOSE 3001
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3001/api/health').then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))"]

ENTRYPOINT ["tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
