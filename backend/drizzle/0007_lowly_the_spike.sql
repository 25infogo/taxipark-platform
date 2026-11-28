CREATE TYPE "public"."booking_status" AS ENUM('REQUESTED', 'BOOKED', 'BOARDED', 'DONE', 'CANCELLED', 'NO_SHOW');--> statement-breakpoint
CREATE TYPE "public"."trip_kind" AS ENUM('INTERCITY', 'LINE');--> statement-breakpoint
CREATE TYPE "public"."trip_status" AS ENUM('SCHEDULED', 'BOARDING', 'ON_ROUTE', 'FINISHED', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"number" serial NOT NULL,
	"kind" "trip_kind" NOT NULL,
	"trip_id" text,
	"direction_id" text,
	"line_id" text,
	"client_id" text,
	"seats" integer[] DEFAULT '{}' NOT NULL,
	"seat_count" integer NOT NULL,
	"whole_car" boolean DEFAULT false NOT NULL,
	"from_stop" integer,
	"to_stop" integer,
	"pickup_address" text,
	"pickup_lat" double precision,
	"pickup_lng" double precision,
	"dropoff_address" text,
	"dropoff_lat" double precision,
	"dropoff_lng" double precision,
	"wanted_at" timestamp with time zone,
	"price" integer NOT NULL,
	"passenger_name" text,
	"passenger_phone" text,
	"comment" text,
	"status" "booking_status" DEFAULT 'BOOKED' NOT NULL,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"boarded_at" timestamp with time zone,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "directions" (
	"id" text PRIMARY KEY NOT NULL,
	"from_city" text NOT NULL,
	"to_city" text NOT NULL,
	"from_lat" double precision NOT NULL,
	"from_lng" double precision NOT NULL,
	"to_lat" double precision NOT NULL,
	"to_lng" double precision NOT NULL,
	"distance_km" integer NOT NULL,
	"duration_min" integer NOT NULL,
	"seat_price" integer NOT NULL,
	"car_price" integer NOT NULL,
	"front_seat_extra" integer DEFAULT 0 NOT NULL,
	"commission_percent" double precision DEFAULT 10 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lines" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT '#2563eb' NOT NULL,
	"stops" jsonb NOT NULL,
	"seat_price" integer NOT NULL,
	"commission_percent" double precision DEFAULT 10 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" "trip_kind" NOT NULL,
	"direction_id" text,
	"line_id" text,
	"forward" boolean DEFAULT true NOT NULL,
	"driver_id" text NOT NULL,
	"depart_at" timestamp with time zone NOT NULL,
	"seats_total" integer NOT NULL,
	"whole_car_allowed" boolean DEFAULT true NOT NULL,
	"status" "trip_status" DEFAULT 'SCHEDULED' NOT NULL,
	"stop_idx" integer DEFAULT 0 NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "cars" ADD COLUMN "seats" integer DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "services" text[] DEFAULT '{"TAXI"}' NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "line_id" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_direction_id_directions_id_fk" FOREIGN KEY ("direction_id") REFERENCES "public"."directions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_line_id_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_client_id_users_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_direction_id_directions_id_fk" FOREIGN KEY ("direction_id") REFERENCES "public"."directions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_line_id_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bookings_trip_idx" ON "bookings" USING btree ("trip_id");--> statement-breakpoint
CREATE INDEX "bookings_client_idx" ON "bookings" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX "trips_dir_idx" ON "trips" USING btree ("direction_id","depart_at");--> statement-breakpoint
CREATE INDEX "trips_drv_idx" ON "trips" USING btree ("driver_id","status");