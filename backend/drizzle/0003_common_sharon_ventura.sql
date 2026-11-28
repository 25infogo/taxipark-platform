ALTER TABLE "users" ADD COLUMN "app_version" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "app_build" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "app_platform" text;