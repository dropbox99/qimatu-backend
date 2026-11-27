CREATE TYPE "public"."inquiry_status" AS ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED');--> statement-breakpoint
CREATE TYPE "public"."inquiry_type" AS ENUM('CALL_STAFF', 'REQUEST_BILL', 'QUESTION', 'COMPLAINT', 'OTHER');--> statement-breakpoint
CREATE TABLE "customer_inquiries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" varchar(64),
	"order_type" "order_type" NOT NULL,
	"table_id" uuid,
	"type" "inquiry_type" DEFAULT 'QUESTION' NOT NULL,
	"status" "inquiry_status" DEFAULT 'OPEN' NOT NULL,
	"customer_name" varchar(80),
	"message" text NOT NULL,
	"staff_reply" text,
	"resolved_by_staff_id" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer_inquiries" ADD CONSTRAINT "customer_inquiries_session_id_qr_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."qr_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_inquiries" ADD CONSTRAINT "customer_inquiries_table_id_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."tables"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_inquiries" ADD CONSTRAINT "customer_inquiries_resolved_by_staff_id_staff_users_id_fk" FOREIGN KEY ("resolved_by_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_customer_inquiries_status" ON "customer_inquiries" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_customer_inquiries_created_at" ON "customer_inquiries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_customer_inquiries_table_id" ON "customer_inquiries" USING btree ("table_id");