CREATE TABLE "radio_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"channel" text NOT NULL,
	"driver_id" text,
	"from_user_id" text NOT NULL,
	"from_role" "role" NOT NULL,
	"duration_ms" integer NOT NULL,
	"mime" text NOT NULL,
	"path" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "radio_messages" ADD CONSTRAINT "radio_messages_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radio_messages" ADD CONSTRAINT "radio_messages_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "radio_chan_idx" ON "radio_messages" USING btree ("channel","driver_id","created_at");