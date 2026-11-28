# syntax=docker/dockerfile:1
FROM node@sha256:519b9d98b6eaca701fd4692e984f96f20e6a441030a2ea612cb329a30c810b5f AS base

FROM base AS builder
WORKDIR /app
COPY . .
RUN --mount=type=secret,id=npm_token \
    sh -c 'TOKEN="$(cat /run/secrets/npm_token 2>/dev/null || true)"; \
      export NODE_AUTH_TOKEN="$TOKEN"; \
      export pnpm_config__auth="{\"https://npm.pkg.github.com\":{\"@espoem\":{\"authToken\":\"$TOKEN\"}}}"; \
      npm install -g pnpm@12.23.0 && \
      pnpm install --frozen-lockfile && \
      pnpm exec nx build api && \
      pnpm deploy --filter @teleward/api --prod /app/deployed'

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 --gid nodejs nodejs
COPY --from=builder --chown=nodejs:nodejs /app/deployed ./
# getMigrationsFolder() resolves to <app root>/src/infrastructure/persistence/migrations.
COPY --from=builder --chown=nodejs:nodejs /app/apps/api/src/infrastructure/persistence/migrations ./src/infrastructure/persistence/migrations
USER nodejs
EXPOSE 3000
CMD ["node", "--import", "./dist/telemetry.js", "dist/main.js"]