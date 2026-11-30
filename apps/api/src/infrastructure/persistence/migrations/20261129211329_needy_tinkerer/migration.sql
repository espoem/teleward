CREATE TABLE "monitoring_alerts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"station_id" text NOT NULL,
	"bed_id" uuid,
	"severity" text DEFAULT 'normal' NOT NULL,
	"message" text,
	"acknowledged_by" text,
	"acknowledged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_alerts_severity_value_set" CHECK (severity IN ('normal', 'warning', 'critical'))
);
--> statement-breakpoint
CREATE TABLE "monitoring_ward_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"station_id" text NOT NULL,
	"seq" bigint NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_ward_events_station_seq_unique" UNIQUE("station_id","seq")
);
--> statement-breakpoint
CREATE INDEX "monitoring_alerts_station_idx" ON "monitoring_alerts" ("station_id","id");--> statement-breakpoint
CREATE INDEX "monitoring_ward_events_station_seq_idx" ON "monitoring_ward_events" ("station_id","seq");--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_bed_id_monitoring_beds_id_fkey" FOREIGN KEY ("bed_id") REFERENCES "monitoring_beds"("id");