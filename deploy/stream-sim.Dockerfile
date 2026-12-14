# syntax=docker/dockerfile:1
# The stream-sim image: Node plus the pinned static ffmpeg. Every FROM is a multi-arch index digest
# (linux/amd64 and linux/arm64); the tag lets Renovate track updates. The node:26-slim digest matches
# deploy/api.Dockerfile, and the ffmpeg digest matches FFMPEG_IMAGE in apps/stream-sim/src/ffmpeg.ts
# (ffmpeg.spec.ts fails when they drift apart).
FROM docker.io/mwader/static-ffmpeg:9.1@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9 AS ffmpeg

FROM --platform=$BUILDPLATFORM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS builder
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"
# The GitHub Packages token enters as a BuildKit secret, never as ARG or ENV (see deploy/api.Dockerfile).
RUN --mount=type=secret,id=npm_token \
    sh -c 'TOKEN="$(cat /run/secrets/npm_token 2>/dev/null || true)"; \
      export pnpm_config__auth="{\"https://npm.pkg.github.com\":{\"@espoem\":{\"authToken\":\"$TOKEN\"}}}"; \
      pnpm fetch --ignore-scripts'
COPY . .
RUN --mount=type=secret,id=npm_token \
    sh -c 'TOKEN="$(cat /run/secrets/npm_token 2>/dev/null || true)"; \
      export pnpm_config__auth="{\"https://npm.pkg.github.com\":{\"@espoem\":{\"authToken\":\"$TOKEN\"}}}"; \
      pnpm install --frozen-lockfile && \
      pnpm exec nx build stream-sim && \
      pnpm deploy --filter @teleward/stream-sim --prod /app/deployed'

FROM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS runner
WORKDIR /app
ENV NODE_ENV=production FFMPEG_MODE=binary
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
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
COPY --from=builder --chown=1001:1001 /app/deployed/node_modules ./node_modules
COPY --from=builder --chown=1001:1001 /app/deployed/dist ./dist
COPY --from=builder --chown=1001:1001 /app/deployed/package.json ./
USER 1001:1001
# A producer is healthy while its pinned ffmpeg runs; the chart uses an exec probe with the same test.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "const f=require('fs');process.exit(f.readdirSync('/proc').filter(p=>/^[0-9]+$/.test(p)).some(p=>{try{return f.readFileSync('/proc/'+p+'/comm','utf8').trim()==='ffmpeg'}catch{return false}})?0:1)"]
CMD ["node", "dist/main.js"]
