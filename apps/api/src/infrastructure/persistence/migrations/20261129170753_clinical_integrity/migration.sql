-- Additive. The CHECK constraints are NOT VALID: they bind every new and updated row, while a legacy row written
-- before the value sets existed does not block the migration. A later contract step validates them once the
-- data is clean. The foreign keys are fully checked: an orphan row fails this migration (it runs in one
-- transaction, so nothing is half applied) and needs a human decision, not a silent delete.
ALTER TABLE "clinical_patients" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "clinical_encounters" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "clinical_observations" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
CREATE INDEX "clinical_encounters_patient_idx" ON "clinical_encounters" ("patient_id","id");--> statement-breakpoint
CREATE INDEX "clinical_observations_patient_idx" ON "clinical_observations" ("patient_id","id");--> statement-breakpoint
CREATE INDEX "clinical_observations_encounter_idx" ON "clinical_observations" ("encounter_id");--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_patient_id_clinical_patients_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_patients"("id");--> statement-breakpoint
ALTER TABLE "clinical_observations" ADD CONSTRAINT "clinical_observations_patient_id_clinical_patients_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_patients"("id");--> statement-breakpoint
ALTER TABLE "clinical_observations" ADD CONSTRAINT "clinical_observations_encounter_id_clinical_encounters_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "clinical_encounters"("id");--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_status_value_set" CHECK (status IN ('planned', 'arrived', 'triaged', 'in-progress', 'onleave', 'finished', 'cancelled', 'entered-in-error', 'unknown')) NOT VALID;--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_class_value_set" CHECK (class_code IN ('AMB', 'EMER', 'FLD', 'HH', 'IMP', 'ACUTE', 'NONAC', 'OBSENC', 'PRENC', 'SS', 'VR')) NOT VALID;--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_reason_length" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500) NOT VALID;--> statement-breakpoint
ALTER TABLE "clinical_observations" ADD CONSTRAINT "clinical_observations_status_value_set" CHECK (status IN ('registered', 'preliminary', 'final', 'amended', 'corrected', 'cancelled', 'entered-in-error', 'unknown')) NOT VALID;--> statement-breakpoint
ALTER TABLE "clinical_observations" ADD CONSTRAINT "clinical_observations_code_length" CHECK (char_length("code") BETWEEN 1 AND 200) NOT VALID;--> statement-breakpoint
ALTER TABLE "clinical_observations" ADD CONSTRAINT "clinical_observations_value_length" CHECK (char_length("value") BETWEEN 1 AND 500) NOT VALID;--> statement-breakpoint
ALTER TABLE "clinical_observations" ADD CONSTRAINT "clinical_observations_unit_length" CHECK ("unit" IS NULL OR char_length("unit") BETWEEN 1 AND 50) NOT VALID;--> statement-breakpoint
ALTER TABLE "clinical_patients" ADD CONSTRAINT "clinical_patients_name_length" CHECK (char_length("name") BETWEEN 1 AND 200) NOT VALID;