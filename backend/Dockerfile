# syntax=docker/dockerfile:1
# Build from the repo root: docker build -f backend/Dockerfile -t coffee-api .
#
# Two images come out of this file:
#   (default)          the server, and nothing else
#   --target release   for the release step: prisma migrate deploy, and
#                      scripts/bootstrap-platform.ts on an empty platform

FROM node:24-slim AS base
# Prisma's engine links against OpenSSL
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS manifests
ENV PNPM_HOME=/pnpm COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
# It generates the Prisma client, which the build stage does with the schema
RUN npm pkg delete scripts.prepare

FROM manifests AS prod-deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @coffee-shop/backend --store-dir /pnpm/store

FROM manifests AS build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @coffee-shop/backend --store-dir /pnpm/store
COPY backend/ backend/
# prisma.config.ts wants the variable to exist; generate never connects
RUN DATABASE_URL=postgresql://build@localhost/build pnpm --filter @coffee-shop/backend build

FROM build AS release
WORKDIR /app/backend
USER node
CMD ["../node_modules/.bin/prisma", "migrate", "deploy"]

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules node_modules
# The generated client: installing packages does not create it
COPY --from=build /app/node_modules/.prisma node_modules/.prisma
COPY --from=build /app/backend/package.json backend/
COPY --from=build /app/backend/dist backend/dist
WORKDIR /app/backend
# Exported reports are written here
RUN install -d -o node -g node storage
USER node
EXPOSE 5004
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 5004}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Not through npm or pnpm: node has to receive SIGTERM to shut down cleanly
CMD ["node", "--enable-source-maps", "dist/server.js"]
