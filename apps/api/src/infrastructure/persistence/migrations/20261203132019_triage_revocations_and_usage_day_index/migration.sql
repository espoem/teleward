CREATE TABLE "triage_proposal_revocations" (
	"proposal_id" uuid PRIMARY KEY,
	"revoked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "triage_daily_usage_day_idx" ON "triage_daily_usage" ("day");