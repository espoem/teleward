# syntax=docker/dockerfile:1
# The web image serves the production React Router build with @react-router/serve, the small pinned
# production server from the framework itself. SPA mode was rejected because the Directory SEO loaders
# and the root HydrateFallback make it fail; see docs/adr/0012-kubernetes-and-ecs-express.md.
# Every FROM is a multi-arch index digest (linux/amd64 and linux/arm64); the tag lets Renovate track updates.
# The builder always runs on the build platform, so a cross-platform build never emulates Node.
FROM --platform=$BUILDPLATFORM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS builder
WORKDIR /app
# Manifest-first: the dependency layers below change only with the lockfile or the pnpm version.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"
# The GitHub Packages token enters as a BuildKit secret, never as ARG or ENV (see deploy/api.Dockerfile).
RUN --mount=type=secret,id=npm_token \
    sh -c 'TOKEN="$(cat /run/secrets/npm_token 2>/dev/null || true)"; \
      export pnpm_config__auth="{\"https://npm.pkg.github.com\":{\"@espoem\":{\"authToken\":\"$TOKEN\"}}}"; \
      pnpm fetch --ignore-scripts'
COPY . .
# Vite inlines these while it builds. The values are placeholders that deploy/web-runtime-config.ts replaces from the
# container environment at start, so one image serves any deployment (docs/adr/0016). They are not secrets.
ENV VITE_COGNITO_ISSUER=https://runtime-config.invalid/VITE_COGNITO_ISSUER \
    VITE_COGNITO_CLIENT_ID=runtime-config-VITE_COGNITO_CLIENT_ID \
    VITE_COGNITO_AUTHORIZATION_ENDPOINT=https://runtime-config.invalid/VITE_COGNITO_AUTHORIZATION_ENDPOINT \
    VITE_COGNITO_TOKEN_ENDPOINT=https://runtime-config.invalid/VITE_COGNITO_TOKEN_ENDPOINT \
    VITE_COGNITO_LOGOUT_ENDPOINT=https://runtime-config.invalid/VITE_COGNITO_LOGOUT_ENDPOINT \
    VITE_MEDIA_GATEWAY_URL=wss://runtime-config.invalid/VITE_MEDIA_GATEWAY_URL
RUN --mount=type=secret,id=npm_token \
    sh -c 'TOKEN="$(cat /run/secrets/npm_token 2>/dev/null || true)"; \
      export pnpm_config__auth="{\"https://npm.pkg.github.com\":{\"@espoem\":{\"authToken\":\"$TOKEN\"}}}"; \
      pnpm install --frozen-lockfile && \
      pnpm exec nx build web && \
      pnpm deploy --filter @teleward/web --prod /app/deployed'
# Keep only the server, the static assets and the production dependencies that serve them.
RUN mkdir -p /app/runtime && \
    cp -r /app/deployed/node_modules /app/deployed/package.json /app/runtime/ && \
    cp -r /app/apps/web/build /app/runtime/build

FROM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS runner
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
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
COPY --chown=1001:1001 deploy/web-runtime-config.ts ./web-runtime-config.ts
USER 1001:1001
EXPOSE 3000
# TCP probe: the framework has no health route, and adding one would change the public route tree.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "require('net').connect(3000,'127.0.0.1').on('connect',function(){process.exit(0)}).on('error',function(){process.exit(1)})"]
CMD ["sh", "-c", "node web-runtime-config.ts && exec node_modules/.bin/react-router-serve build/server/index.js"]
