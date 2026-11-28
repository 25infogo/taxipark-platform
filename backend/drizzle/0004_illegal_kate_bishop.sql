CREATE TYPE "public"."taxi_license_status" AS ENUM('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED');--> statement-breakpoint
ALTER TYPE "public"."doc_type" ADD VALUE 'TAXI_LICENSE';--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "taxi_license_number" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "taxi_license_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "taxi_license_status" "taxi_license_status";--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "taxi_license_comment" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "taxi_license_submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "taxi_license_reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "taxi_license_reviewed_by" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "taxi_license_warned_days" integer;