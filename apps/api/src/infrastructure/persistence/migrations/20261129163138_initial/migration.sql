CREATE TYPE "user_role" AS ENUM('doctor', 'nurse', 'patient');--> statement-breakpoint
CREATE TABLE "scheduling_appointments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"patient_id" uuid NOT NULL,
	"clinician_id" uuid NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clinical_patients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"birth_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "directory_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"natural_key" text NOT NULL UNIQUE,
	"version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"ico" text NOT NULL,
	"place_of_care_id" text NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"provider_type" text NOT NULL,
	"specialties" text[] NOT NULL,
	"care_forms" text[] DEFAULT '{}'::text[] NOT NULL,
	"address" jsonb NOT NULL,
	"geo" jsonb,
	"contacts" jsonb NOT NULL,
	"attribution" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "monitoring_beds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"station_id" text NOT NULL,
	"label" text NOT NULL,
	"status" text DEFAULT 'idle' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY,
	"aggregate_type" text NOT NULL,
	"aggregate_id" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"trace_context" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"email" text NOT NULL UNIQUE,
	"role" "user_role" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
