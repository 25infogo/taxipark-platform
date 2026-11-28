CREATE TYPE "public"."sms_kind" AS ENUM('OTP', 'NOTICE', 'TEST');--> statement-breakpoint
CREATE TYPE "public"."sms_status" AS ENUM('QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'FAILED', 'EXPIRED');--> statement-breakpoint
CREATE TABLE "sms_gateways" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"sim_slot" integer,
	"per_minute_limit" integer DEFAULT 20 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"battery" integer,
	"charging" boolean,
	"signal" integer,
	"sim_operator" text,
	"phone_model" text,
	"app_version" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sms_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"phone" text NOT NULL,
	"text" text NOT NULL,
	"kind" "sms_kind" DEFAULT 'NOTICE' NOT NULL,
	"status" "sms_status" DEFAULT 'QUEUED' NOT NULL,
	"provider" text,
	"gateway_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"expires_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sms_messages" ADD CONSTRAINT "sms_messages_gateway_id_sms_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."sms_gateways"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sms_status_idx" ON "sms_messages" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "sms_gw_idx" ON "sms_messages" USING btree ("gateway_id","created_at");