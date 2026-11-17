ALTER TABLE "commerce_orders" ADD COLUMN "carrier" text;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "tracking_number" text;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_tracking_check" CHECK (("commerce_orders"."carrier" is null) = ("commerce_orders"."tracking_number" is null));