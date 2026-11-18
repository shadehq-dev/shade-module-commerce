ALTER TABLE "commerce_reservations" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "commerce_reservations" CASCADE;--> statement-breakpoint
ALTER TABLE "commerce_stock" DROP CONSTRAINT "commerce_stock_check";--> statement-breakpoint
ALTER TABLE "commerce_orders" DROP COLUMN "ip_hash";--> statement-breakpoint
ALTER TABLE "commerce_stock" DROP COLUMN "reserved";--> statement-breakpoint
ALTER TABLE "commerce_stock" ADD CONSTRAINT "commerce_stock_check" CHECK ("commerce_stock"."on_hand" >= 0);