ALTER TABLE "order_items" ADD COLUMN "is_prepared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "prepared_at" timestamp with time zone;