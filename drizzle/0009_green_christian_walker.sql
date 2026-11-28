ALTER TABLE "orders" ADD COLUMN "bill_handed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "qr_codes" ADD COLUMN "raw_token" varchar(128);