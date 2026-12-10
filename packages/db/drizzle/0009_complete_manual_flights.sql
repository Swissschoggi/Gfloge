-- The initial migrations created a minimal manual_flights table, while the
-- schema and Drizzle snapshots already described the full record. Any insert
-- through Drizzle therefore referenced columns that did not exist and failed
-- with a 500 (for example "column actual_departure does not exist").
--
-- This migration brings existing databases in line. It is written defensively
-- because a fresh install may already have some of these columns from a later
-- baseline.

DO $$ BEGIN
  CREATE TYPE "public"."flight_record_source" AS ENUM('manual', 'imported', 'observed', 'scheduled');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

ALTER TABLE "manual_flights"
  ADD COLUMN IF NOT EXISTS "actual_departure" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "actual_arrival" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "dep_terminal" text,
  ADD COLUMN IF NOT EXISTS "dep_gate" text,
  ADD COLUMN IF NOT EXISTS "arr_terminal" text,
  ADD COLUMN IF NOT EXISTS "arr_gate" text,
  ADD COLUMN IF NOT EXISTS "scheduled_gate_departure" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "actual_gate_departure" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "scheduled_takeoff" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "actual_takeoff" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "scheduled_landing" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "actual_landing" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "scheduled_gate_arrival" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "actual_gate_arrival" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "cancelled" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "diverted_to_airport_id" uuid,
  ADD COLUMN IF NOT EXISTS "aircraft_registration" text,
  ADD COLUMN IF NOT EXISTS "seat" text,
  ADD COLUMN IF NOT EXISTS "seat_type" text,
  ADD COLUMN IF NOT EXISTS "cabin" "cabin_class" DEFAULT 'none' NOT NULL,
  ADD COLUMN IF NOT EXISTS "booking_reference" text,
  ADD COLUMN IF NOT EXISTS "flight_reason" text,
  ADD COLUMN IF NOT EXISTS "note" text,
  ADD COLUMN IF NOT EXISTS "rating" smallint,
  ADD COLUMN IF NOT EXISTS "source_type" "flight_record_source" DEFAULT 'manual' NOT NULL,
  ADD COLUMN IF NOT EXISTS "source_name" text,
  ADD COLUMN IF NOT EXISTS "source_record_id" text,
  ADD COLUMN IF NOT EXISTS "source_metadata" jsonb,
  ADD COLUMN IF NOT EXISTS "import_batch_id" uuid,
  ADD COLUMN IF NOT EXISTS "imported_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "manual_flights"
    ADD CONSTRAINT "manual_flights_diverted_to_airport_id_airports_id_fk"
    FOREIGN KEY ("diverted_to_airport_id") REFERENCES "public"."airports"("id")
    ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "manual_flights_source_idx"
  ON "manual_flights" USING btree ("user_id", "source_type", "source_name");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "import_batches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "source_format" text NOT NULL,
  "file_name" text,
  "total_rows" integer DEFAULT 0 NOT NULL,
  "imported_count" integer DEFAULT 0 NOT NULL,
  "enriched_count" integer DEFAULT 0 NOT NULL,
  "skipped_count" integer DEFAULT 0 NOT NULL,
  "failed_count" integer DEFAULT 0 NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "import_batches"
    ADD CONSTRAINT "import_batches_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "public"."users"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "import_batches_user_idx"
  ON "import_batches" USING btree ("user_id", "created_at");
