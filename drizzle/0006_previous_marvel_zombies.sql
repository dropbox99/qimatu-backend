ALTER TABLE "customer_inquiries" ADD COLUMN "assigned_waiter_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "qr_sessions" ADD COLUMN "waiter_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_inquiries" ADD CONSTRAINT "customer_inquiries_assigned_waiter_staff_id_staff_users_id_fk" FOREIGN KEY ("assigned_waiter_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_sessions" ADD CONSTRAINT "qr_sessions_waiter_staff_id_staff_users_id_fk" FOREIGN KEY ("waiter_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_customer_inquiries_waiter_id" ON "customer_inquiries" USING btree ("assigned_waiter_staff_id");