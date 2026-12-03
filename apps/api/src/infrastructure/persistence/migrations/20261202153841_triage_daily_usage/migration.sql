CREATE TABLE "triage_daily_usage" (
	"subject" text,
	"day" date,
	"used" integer NOT NULL,
	CONSTRAINT "triage_daily_usage_pkey" PRIMARY KEY("subject","day"),
	CONSTRAINT "triage_daily_usage_subject_text" CHECK ("subject" ~ '^[\x21-\x7e]{1,128}$'),
	CONSTRAINT "triage_daily_usage_used_positive" CHECK ("used" >= 1)
);
