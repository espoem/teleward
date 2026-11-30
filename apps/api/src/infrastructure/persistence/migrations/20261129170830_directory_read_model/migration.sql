-- The table was a placeholder (source_id, specialty) and its rows cannot satisfy the new NOT NULL
-- columns. It is a projection rebuilt from provider.upserted events, so clearing it loses nothing.
DELETE FROM "directory_providers";--> statement-breakpoint
-- Trigram indexes serve substring search; pg_trgm is a trusted extension (PostgreSQL 13+).
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
ALTER TABLE "directory_providers" DROP CONSTRAINT "directory_providers_source_id_key";--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "natural_key" text NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "version" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "event_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "event_time" timestamp with time zone NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "content_hash" text NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "ico" text NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "place_of_care_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "legal_name" text;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "provider_type" text NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "specialties" text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "care_forms" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "address" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "geo" jsonb;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "contacts" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "attribution" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "directory_providers" DROP COLUMN "source_id";--> statement-breakpoint
ALTER TABLE "directory_providers" DROP COLUMN "specialty";--> statement-breakpoint
ALTER TABLE "directory_providers" ADD CONSTRAINT "directory_providers_natural_key_key" UNIQUE("natural_key");--> statement-breakpoint
CREATE INDEX "directory_providers_name_id_idx" ON "directory_providers" ("name","id");--> statement-breakpoint
CREATE INDEX "directory_providers_name_trgm_idx" ON "directory_providers" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "directory_providers_municipality_trgm_idx" ON "directory_providers" USING gin (("address"->>'municipality') gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "directory_providers_specialties_idx" ON "directory_providers" USING gin ("specialties");--> statement-breakpoint
ALTER TABLE "directory_providers" ADD CONSTRAINT "directory_providers_version_positive" CHECK ("version" >= 1);--> statement-breakpoint
ALTER TABLE "directory_providers" ADD CONSTRAINT "directory_providers_ico_format" CHECK ("ico" ~ '^[0-9]{8}$');--> statement-breakpoint
ALTER TABLE "directory_providers" ADD CONSTRAINT "directory_providers_content_hash_format" CHECK ("content_hash" ~ '^sha256:[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "directory_providers" ADD CONSTRAINT "directory_providers_name_not_blank" CHECK (btrim("name") <> '');