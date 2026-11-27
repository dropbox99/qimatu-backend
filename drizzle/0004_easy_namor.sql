CREATE TABLE "waiter_tips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"waiter_staff_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waiter_tips_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "waiter_tips_amount_positive" CHECK ("waiter_tips"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "served_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "waiter_tips" ADD CONSTRAINT "waiter_tips_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiter_tips" ADD CONSTRAINT "waiter_tips_waiter_staff_id_staff_users_id_fk" FOREIGN KEY ("waiter_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_waiter_tips_waiter_staff_id" ON "waiter_tips" USING btree ("waiter_staff_id");--> statement-breakpoint
CREATE INDEX "idx_waiter_tips_created_at" ON "waiter_tips" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_served_by_staff_id_staff_users_id_fk" FOREIGN KEY ("served_by_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;