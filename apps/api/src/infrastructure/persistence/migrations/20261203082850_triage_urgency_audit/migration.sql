CREATE TABLE "triage_urgency_audit" (
	"proposal_id" uuid PRIMARY KEY,
	"appointment_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"old_urgency" smallint NOT NULL,
	"new_urgency" smallint NOT NULL,
	"rationale" text NOT NULL,
	"model" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "triage_urgency_audit_actor_text" CHECK ("actor" ~ '^[\x21-\x7e]{1,128}$'),
	CONSTRAINT "triage_urgency_audit_urgency_range" CHECK ("old_urgency" BETWEEN 1 AND 5 AND "new_urgency" BETWEEN 1 AND 5),
	CONSTRAINT "triage_urgency_audit_rationale_len" CHECK (char_length("rationale") BETWEEN 3 AND 500)
);
--> statement-breakpoint
CREATE INDEX "triage_urgency_audit_appointment_idx" ON "triage_urgency_audit" ("appointment_id","applied_at");--> statement-breakpoint
ALTER TABLE "triage_urgency_audit" ADD CONSTRAINT "triage_urgency_audit_j8dvm0Gl25H6_fkey" FOREIGN KEY ("appointment_id") REFERENCES "scheduling_appointments"("id");