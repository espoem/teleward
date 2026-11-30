CREATE TABLE "monitoring_alert_notifications" (
	"event_id" uuid PRIMARY KEY,
	"event_type" text NOT NULL,
	"alert_id" uuid NOT NULL,
	"station_id" text NOT NULL,
	"severity" text,
	"summary" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"notified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_alert_notifications_type_value_set" CHECK (event_type IN ('monitoring.alert.raised', 'monitoring.alert.acknowledged')),
	CONSTRAINT "monitoring_alert_notifications_summary_length" CHECK (char_length("summary") BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "monitoring_alerts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"station_id" text NOT NULL,
	"bed_id" uuid,
	"observation_id" uuid NOT NULL,
	"severity" text NOT NULL,
	"code" text NOT NULL,
	"value" text NOT NULL,
	"unit" text,
	"acknowledged_by" text,
	"acknowledged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_alerts_station_slug" CHECK ("station_id" ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
	CONSTRAINT "monitoring_alerts_severity_value_set" CHECK (severity IN ('normal', 'warning', 'critical')),
	CONSTRAINT "monitoring_alerts_acknowledged_pair" CHECK (("acknowledged_by" IS NULL) = ("acknowledged_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "monitoring_ward_counters" (
	"station_id" text PRIMARY KEY,
	"last_seq" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "monitoring_ward_events" (
	"station_id" text,
	"seq" bigint,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_ward_events_pkey" PRIMARY KEY("station_id","seq"),
	CONSTRAINT "monitoring_ward_events_seq_positive" CHECK ("seq" > 0),
	CONSTRAINT "monitoring_ward_events_type_value_set" CHECK (event_type IN ('observation', 'alert.raised', 'alert.acknowledged'))
);
--> statement-breakpoint
CREATE INDEX "monitoring_alert_notifications_alert_idx" ON "monitoring_alert_notifications" ("alert_id");--> statement-breakpoint
CREATE INDEX "monitoring_alerts_station_idx" ON "monitoring_alerts" ("station_id","id");--> statement-breakpoint
CREATE INDEX "monitoring_ward_events_created_idx" ON "monitoring_ward_events" ("created_at");--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "outbox" ("created_at") WHERE "published_at" IS NULL;--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_bed_id_monitoring_beds_id_fkey" FOREIGN KEY ("bed_id") REFERENCES "monitoring_beds"("id");--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_observation_id_clinical_observations_id_fkey" FOREIGN KEY ("observation_id") REFERENCES "clinical_observations"("id");