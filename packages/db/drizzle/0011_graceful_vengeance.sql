ALTER TABLE "historical_datasets" ADD COLUMN "disk_bytes" integer;--> statement-breakpoint
ALTER TABLE "historical_datasets" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "historical_datasets" ADD COLUMN "last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "historical_datasets" ADD COLUMN "last_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "historical_datasets" ADD COLUMN "heartbeat_at" timestamp with time zone;