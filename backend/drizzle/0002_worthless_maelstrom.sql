CREATE TABLE "app_releases" (
	"id" text PRIMARY KEY NOT NULL,
	"app" text NOT NULL,
	"platform" text NOT NULL,
	"version" text NOT NULL,
	"build" integer NOT NULL,
	"min_build" integer DEFAULT 0 NOT NULL,
	"changelog" text,
	"file_path" text,
	"store_url" text,
	"size" integer,
	"sha256" text,
	"published_by_id" text,
	"telegram_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "rel_app_idx" ON "app_releases" USING btree ("app","platform","build");