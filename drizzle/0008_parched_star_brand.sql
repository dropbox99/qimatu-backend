ALTER TYPE "public"."order_status" ADD VALUE 'SERVED' BEFORE 'COMPLETED';--> statement-breakpoint
ALTER TABLE "waiter_tips" DROP CONSTRAINT "waiter_tips_amount_positive";--> statement-breakpoint
ALTER TABLE "waiter_tips" ALTER COLUMN "amount" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "served_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "preferred_payment_method" varchar(20);--> statement-breakpoint
ALTER TABLE "waiter_tips" ADD COLUMN "rating" integer;--> statement-breakpoint
ALTER TABLE "waiter_tips" ADD CONSTRAINT "waiter_tips_amount_non_negative" CHECK ("waiter_tips"."amount" >= 0);