-- Additive. The Appointment table of the first migrations was a stub (free-text status, no Station, a required
-- clinician). Nothing is dropped or renamed; the changes below run in one transaction.
-- Legacy rows: a status outside the FHIR value set becomes `booked`; every legacy row gets the Station `icu-1` (the
-- only Station that existed) and the reason "Legacy appointment"; where two active legacy rows hold one Slot of a
-- Station, the older keeps it and the later ones are cancelled, because the new unique index would refuse both. The
-- grid CHECK is NOT VALID, so a legacy start that is not on the half hour does not block the migration but every
-- new or updated row must be on the grid. The foreign key to the Patient is fully checked: an orphan fails the
-- migration and needs a person's decision, not a silent delete.
UPDATE "scheduling_appointments" SET "status" = 'booked' WHERE "status" NOT IN ('proposed', 'booked', 'arrived', 'fulfilled', 'cancelled', 'noshow');--> statement-breakpoint
CREATE TABLE "scheduling_waiting_room_counters" (
	"station_id" text PRIMARY KEY,
	"last_seq" bigint NOT NULL,
	CONSTRAINT "scheduling_waiting_room_counters_station_slug" CHECK ("station_id" ~ '^[a-z0-9][a-z0-9-]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "scheduling_waiting_room_events" (
	"station_id" text,
	"seq" bigint,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduling_waiting_room_events_pkey" PRIMARY KEY("station_id","seq"),
	CONSTRAINT "scheduling_waiting_room_events_station_slug" CHECK ("station_id" ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
	CONSTRAINT "scheduling_waiting_room_events_seq_positive" CHECK ("seq" > 0),
	CONSTRAINT "scheduling_waiting_room_events_type_value_set" CHECK (event_type IN ('queue', 'called', 'left'))
);
--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD COLUMN "station_id" text NOT NULL DEFAULT 'icu-1';--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ALTER COLUMN "station_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD COLUMN "reason" text NOT NULL DEFAULT 'Legacy appointment';--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ALTER COLUMN "reason" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD COLUMN "triage_urgency" smallint DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD COLUMN "arrived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD COLUMN "called_by" text;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD COLUMN "called_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD COLUMN "appointment_id" uuid;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ALTER COLUMN "clinician_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ALTER COLUMN "status" SET DEFAULT 'booked';--> statement-breakpoint
UPDATE "scheduling_appointments" AS later SET "status" = 'cancelled' WHERE later."status" NOT IN ('cancelled', 'noshow') AND EXISTS (SELECT 1 FROM "scheduling_appointments" AS earlier WHERE earlier."station_id" = later."station_id" AND earlier."scheduled_at" = later."scheduled_at" AND earlier."status" NOT IN ('cancelled', 'noshow') AND (earlier."created_at", earlier."id") < (later."created_at", later."id"));--> statement-breakpoint
CREATE UNIQUE INDEX "scheduling_appointments_slot_uq" ON "scheduling_appointments" ("station_id","scheduled_at") WHERE "status" NOT IN ('cancelled', 'noshow');--> statement-breakpoint
CREATE INDEX "scheduling_appointments_queue_idx" ON "scheduling_appointments" ("station_id","triage_urgency","arrived_at","id") WHERE "status" = 'arrived';--> statement-breakpoint
CREATE INDEX "scheduling_appointments_patient_idx" ON "scheduling_appointments" ("patient_id","id");--> statement-breakpoint
CREATE INDEX "scheduling_appointments_station_idx" ON "scheduling_appointments" ("station_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "clinical_encounters_appointment_uq" ON "clinical_encounters" ("appointment_id");--> statement-breakpoint
CREATE INDEX "scheduling_waiting_room_events_created_idx" ON "scheduling_waiting_room_events" ("created_at");--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_patient_id_clinical_patients_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_patients"("id");--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "scheduling_appointments"("id");--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_status_value_set" CHECK (status IN ('proposed', 'booked', 'arrived', 'fulfilled', 'cancelled', 'noshow'));--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_station_slug" CHECK ("station_id" ~ '^[a-z0-9][a-z0-9-]{0,63}$');--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_reason_text" CHECK (char_length("reason") BETWEEN 3 AND 500 AND "reason" ~ '^[^\u0000-\u001F\u007F-\u009F \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF](?:[^\u0000-\u001F\u007F-\u009F]*[^\u0000-\u001F\u007F-\u009F \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF])?$');--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_triage_urgency_range" CHECK ("triage_urgency" BETWEEN 1 AND 5);--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_slot_aligned" CHECK (extract(epoch FROM "scheduled_at") % 1800 = 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_arrived_at" CHECK ("status" <> 'arrived' OR "arrived_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_called_pair" CHECK (("called_by" IS NULL) = ("called_at" IS NULL));--> statement-breakpoint
ALTER TABLE "scheduling_appointments" ADD CONSTRAINT "scheduling_appointments_called_by_length" CHECK ("called_by" IS NULL OR char_length("called_by") BETWEEN 1 AND 128);