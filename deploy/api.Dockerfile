# syntax=docker/dockerfile:1
# The node:26-slim reference is the multi-arch index digest (linux/amd64 and linux/arm64); the tag lets
# Renovate track updates. Keep both FROM lines on the same digest.
# The builder always runs on the build platform, so a cross-platform build never emulates Node.
# That is safe because the production dependencies are pure JavaScript; a native production
# dependency would need a per-target install stage instead.
FROM --platform=$BUILDPLATFORM node:26-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS builder
WORKDIR /app
# Manifest-first: the dependency layers below change only with the lockfile or the pnpm version.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# The pnpm version comes from package.json `packageManager`, the single source of truth.
RUN npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"
# `pnpm fetch` needs only the lockfile, so this layer is cached until dependencies change. The GitHub
# Packages token enters as a BuildKit secret, never as ARG or ENV, so it stays out of every layer.
# The token is required: the workspace lockfile fetches @espoem/proxyloom-contracts from GitHub
# Packages. pnpm 12 also reads registry metadata for its supply-chain policy check, so the install
# gets the secret instead of running offline.
RUN --mount=type=secret,id=npm_token \
    sh -c 'TOKEN="$(cat /run/secrets/npm_token 2>/dev/null || true)"; \
      export pnpm_config__auth="{\"https://npm.pkg.github.com\":{\"@espoem\":{\"authToken\":\"$TOKEN\"}}}"; \
      pnpm fetch --ignore-scripts'
COPY . .
RUN --mount=type=secret,id=npm_token \
    sh -c 'TOKEN="$(cat /run/secrets/npm_token 2>/dev/null || true)"; \
      export pnpm_config__auth="{\"https://npm.pkg.github.com\":{\"@espoem\":{\"authToken\":\"$TOKEN\"}}}"; \
      pnpm install --frozen-lockfile && \
      pnpm exec nx build api && \
      pnpm deploy --filter @teleward/api --prod /app/deployed'
# Keep only what runs: production dependencies, the build output, and the migrations that
# getMigrationsFolder() resolves to <app root>/src/infrastructure/persistence/migrations.
RUN mkdir -p /app/runtime/src/infrastructure/persistence && \
    cp -r /app/deployed/node_modules /app/deployed/dist /app/deployed/package.json /app/runtime/ && \
    cp -r /app/apps/api/src/infrastructure/persistence/migrations /app/runtime/src/infrastructure/persistence/

FROM node:26-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS runner
WORKDIR /app
ENV NODE_ENV=production
# OpenSSL 3.5.10 fixes CVE-2026-107494 and CVE-2026-124709; the pinned node:26-slim and the newest one (2026-12-01) still ship 3.5.9.
# Drop the libssl3t64 and openssl-provider-legacy pins once Renovate moves the base digest to an image with 3.5.10 or newer (the OpenSSL fix is in newer images).
# glibc 2.41-12+deb13u6 fixes CVE-2026-136270 (HIGH, DSA-6693-1: OUTPUT_CHARSET is not sanitized for AT_SECURE programs); the pinned base ships
# 2.41-12+deb13u5, and the Trivy image scan fails on libc6 and libc-bin without it.
# Drop the libc6 and libc-bin pins once the base digest ships glibc 2.41-12+deb13u6 or newer (the glibc fix is in newer images).
RUN apt-get update && \
    apt-get install -y --no-install-recommends --only-upgrade \
        libssl3t64=3.5.10-1~deb13u1 openssl-provider-legacy=3.5.10-1~deb13u1 \
        libc6=2.41-12+deb13u6 libc-bin=2.41-12+deb13u6 && \
    rm -rf /var/lib/apt/lists/*
# The runtime needs neither npm nor npx, so drop them (smaller image, fewer scanner findings).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx && \
    groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 --gid nodejs nodejs
COPY --from=builder --chown=1001:1001 /app/runtime ./
USER 1001:1001
EXPOSE 3000
# GET /health checks the database and is the same probe the Helm chart uses.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "--import", "@teleward/runtime/lifecycle", "--import", "./dist/telemetry.js", "dist/main.js"]
