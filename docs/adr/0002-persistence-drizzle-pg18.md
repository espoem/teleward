# 2. Persistence with Drizzle ORM and PostgreSQL 18.7

- Status: accepted
- Date: 2026-11-28

## Context

teleward requires structured persistence for its bounded contexts (Identity, Scheduling, Clinical, Monitoring, Directory) and transactional outbox event publishing. The project uses PostgreSQL 18.7 across all environments (local Podman/Docker, Testcontainers, and AWS RDS in eu-north-1) for engine parity. Ticket 28 / issue 28 raised the spike question of whether Drizzle ORM and drizzle-kit `1.0.0-rc.6` generate and apply migrations cleanly against PostgreSQL 18.7.

## Decision

- **Drizzle ORM and drizzle-kit `1.0.0-rc.6` on `pg` (node-postgres).** Exact pins are used. Drizzle schema is located in `apps/api/src/infrastructure/persistence/schema.ts` following Clean Architecture, keeping persistence concerns strictly within the infrastructure layer.
- **PostgreSQL 18.7 verification (ticket 28 resolved).** Verified that `drizzle-kit generate` produces clean PostgreSQL DDL and Drizzle's `migrate()` applies migrations against `docker.io/library/postgres:18.7-alpine` under Testcontainers and compose. Drizzle config loads seamlessly under TypeScript 7 / Node 26.
- **Bounded context tables.** To prove schema design and migrations, minimal concrete tables were implemented for all five bounded contexts:
  - `identity_users` (Identity)
  - `scheduling_appointments` (Scheduling)
  - `clinical_patients` (Clinical)
  - `monitoring_beds` (Monitoring)
  - `directory_providers` (Directory)
- **Transactional Outbox schema and writer.** An `outbox` table is created (`id uuid primary key`, `aggregate_type text`, `aggregate_id text`, `event_type text`, `payload jsonb`, `trace_context jsonb`, `created_at timestamptz`, `published_at timestamptz nullable`, `attempts integer default 0`). The helper `appendToOutbox(tx, domainEvent, options)` appends a CloudEvents 1.0 envelope in the caller's active Drizzle/node-postgres transaction. Integration tests prove atomic state change and outbox persistence, as well as full rollback when a transaction fails.
- **Migration workflow.** Migrations are generated into `apps/api/src/infrastructure/persistence/migrations` via `drizzle-kit generate` and committed to git. They are applied at runtime using Drizzle's programmatic `migrate()` migrator or via the dedicated Nx target `nx run api:migrate`.
- **Integration testing isolation.** Integration tests run via Testcontainers (`@testcontainers/postgresql` and `testcontainers`) in a dedicated Nx target `api:integration`, leaving `nx run-many -t test` lightweight and container-free.

## Consequences

- Schema changes require generating migration SQL with `pnpm exec drizzle-kit generate --config apps/api/drizzle.config.ts` (run from the repository root) or `pnpm exec drizzle-kit generate --config drizzle.config.ts` (run from `apps/api`), and committing the migration folder.
- Production and local start scripts can execute `runMigrations(db)` deterministically before accepting traffic or run `nx run api:migrate`.
- Ticket 28 is fully closed with positive proof on PostgreSQL 18.7.
