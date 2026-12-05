CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"actor_user_id" text,
	"actor_role" "role",
	"action" text NOT NULL,
	"entity" text,
	"entity_id" text,
	"reason" text,
	"before" jsonb,
	"after" jsonb,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_surcharges" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"surcharge_type_id" text NOT NULL,
	"amount" integer NOT NULL,
	"added_by_user_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_by_user_id" text,
	"removed_at" timestamp with time zone,
	"remove_reason" text
);
--> statement-breakpoint
CREATE TABLE "places" (
	"id" text PRIMARY KEY NOT NULL,
	"name_ru" text NOT NULL,
	"name_uz" text NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"kind" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pricing_zones" (
	"id" text PRIMARY KEY NOT NULL,
	"name_ru" text NOT NULL,
	"name_uz" text NOT NULL,
	"polygon" jsonb NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_zones" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"polygon" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "surcharge_types" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name_ru" text NOT NULL,
	"name_uz" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "surcharge_types_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "tariff_surcharges" (
	"tariff_id" text NOT NULL,
	"surcharge_type_id" text NOT NULL,
	"amount" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zone_tariff_surcharges" (
	"zone_tariff_id" text NOT NULL,
	"surcharge_type_id" text NOT NULL,
	"amount" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zone_tariffs" (
	"id" text PRIMARY KEY NOT NULL,
	"pricing_zone_id" text,
	"car_class" "car_class" NOT NULL,
	"zone_fare" integer NOT NULL,
	"outside_per_km" integer NOT NULL,
	"night_coef" double precision DEFAULT 1 NOT NULL,
	"active_from" timestamp with time zone DEFAULT now() NOT NULL,
	"active_to" timestamp with time zone,
	"created_by_id" text
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "pricing_mode" text DEFAULT 'METER' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "pricing_zone_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "zone_tariff_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "est_outside_m" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "final_outside_m" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "surcharges_total" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "price_breakdown" jsonb;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "no_drivers_alert_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_secret" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "order_surcharges" ADD CONSTRAINT "order_surcharges_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_surcharges" ADD CONSTRAINT "order_surcharges_surcharge_type_id_surcharge_types_id_fk" FOREIGN KEY ("surcharge_type_id") REFERENCES "public"."surcharge_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tariff_surcharges" ADD CONSTRAINT "tariff_surcharges_tariff_id_tariffs_id_fk" FOREIGN KEY ("tariff_id") REFERENCES "public"."tariffs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tariff_surcharges" ADD CONSTRAINT "tariff_surcharges_surcharge_type_id_surcharge_types_id_fk" FOREIGN KEY ("surcharge_type_id") REFERENCES "public"."surcharge_types"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zone_tariff_surcharges" ADD CONSTRAINT "zone_tariff_surcharges_zone_tariff_id_zone_tariffs_id_fk" FOREIGN KEY ("zone_tariff_id") REFERENCES "public"."zone_tariffs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zone_tariff_surcharges" ADD CONSTRAINT "zone_tariff_surcharges_surcharge_type_id_surcharge_types_id_fk" FOREIGN KEY ("surcharge_type_id") REFERENCES "public"."surcharge_types"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zone_tariffs" ADD CONSTRAINT "zone_tariffs_pricing_zone_id_pricing_zones_id_fk" FOREIGN KEY ("pricing_zone_id") REFERENCES "public"."pricing_zones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_entity_idx" ON "audit_log" USING btree ("entity","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_actor_idx" ON "audit_log" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "osur_order_idx" ON "order_surcharges" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ts_pk" ON "tariff_surcharges" USING btree ("tariff_id","surcharge_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "zts_pk" ON "zone_tariff_surcharges" USING btree ("zone_tariff_id","surcharge_type_id");--> statement-breakpoint
CREATE INDEX "zt_zone_class_idx" ON "zone_tariffs" USING btree ("pricing_zone_id","car_class","active_to");--> statement-breakpoint
-- Журнал аудита и операции по балансу водителей только дополняются (Принцип III / FR-023).
CREATE OR REPLACE FUNCTION supertaxi_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Таблица % только дополняется: изменение и удаление записей запрещены', TG_TABLE_NAME;
END $$;--> statement-breakpoint
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON "audit_log" FOR EACH ROW EXECUTE FUNCTION supertaxi_append_only();--> statement-breakpoint
CREATE TRIGGER driver_transactions_no_change BEFORE UPDATE OR DELETE ON "driver_transactions" FOR EACH ROW EXECUTE FUNCTION supertaxi_append_only();--> statement-breakpoint
-- Поиск по справочнику мест без учёта опечаток
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "places_name_trgm_idx" ON "places" USING gin ((lower("name_ru" || ' ' || "name_uz")) gin_trgm_ops);
