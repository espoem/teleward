CREATE TYPE "user_role" AS ENUM('doctor', 'nurse', 'patient');--> statement-breakpoint
ALTER TABLE "clinical_patients" ALTER COLUMN "birth_date" SET DATA TYPE date USING "birth_date"::date;--> statement-breakpoint
ALTER TABLE "identity_users" ALTER COLUMN "role" SET DATA TYPE "user_role" USING "role"::"user_role";