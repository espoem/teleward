CREATE TABLE "identity_patient_links" (
	"subject" text PRIMARY KEY,
	"patient_id" uuid NOT NULL UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_patient_links_subject_text" CHECK ("subject" ~ '^[\x21-\x7e]{1,128}$')
);
--> statement-breakpoint
ALTER TABLE "identity_patient_links" ADD CONSTRAINT "identity_patient_links_patient_id_clinical_patients_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_patients"("id") ON DELETE CASCADE;