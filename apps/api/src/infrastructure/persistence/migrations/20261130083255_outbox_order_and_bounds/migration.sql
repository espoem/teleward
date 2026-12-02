CREATE TABLE "monitoring_alert_versions" (
	"alert_id" uuid PRIMARY KEY,
	"version" integer NOT NULL,
	CONSTRAINT "monitoring_alert_versions_positive" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "outbox_aggregate_versions" (
	"aggregate_type" text,
	"aggregate_id" text,
	"last_version" integer NOT NULL,
	CONSTRAINT "outbox_aggregate_versions_pkey" PRIMARY KEY("aggregate_type","aggregate_id")
);
--> statement-breakpoint
-- Rows that exist already get versions 1, 2, 3 ... per aggregate in the order they were written, and the counter
-- starts after them, so the new NOT NULL column and the unique index apply to old and new rows alike.
ALTER TABLE "outbox" ADD COLUMN "aggregate_version" integer;--> statement-breakpoint
UPDATE "outbox" SET "aggregate_version" = ordered."version"
FROM (
	SELECT "id", row_number() OVER (PARTITION BY "aggregate_type", "aggregate_id" ORDER BY "created_at", "id")::integer AS "version"
	FROM "outbox"
) AS ordered
WHERE "outbox"."id" = ordered."id";--> statement-breakpoint
INSERT INTO "outbox_aggregate_versions" ("aggregate_type", "aggregate_id", "last_version")
SELECT "aggregate_type", "aggregate_id", max("aggregate_version") FROM "outbox" GROUP BY "aggregate_type", "aggregate_id";--> statement-breakpoint
ALTER TABLE "outbox" ALTER COLUMN "aggregate_version" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "outbox_aggregate_version_uq" ON "outbox" ("aggregate_type","aggregate_id","aggregate_version");--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_code_length" CHECK (char_length("code") BETWEEN 1 AND 200);--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_value_length" CHECK (char_length("value") BETWEEN 1 AND 32);--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_unit_length" CHECK ("unit" IS NULL OR char_length("unit") BETWEEN 1 AND 50);--> statement-breakpoint
ALTER TABLE "monitoring_ward_counters" ADD CONSTRAINT "monitoring_ward_counters_station_slug" CHECK ("station_id" ~ '^[a-z0-9][a-z0-9-]{0,63}$');--> statement-breakpoint
ALTER TABLE "monitoring_ward_events" ADD CONSTRAINT "monitoring_ward_events_station_slug" CHECK ("station_id" ~ '^[a-z0-9][a-z0-9-]{0,63}$');--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_aggregate_version_positive" CHECK ("aggregate_version" >= 1);