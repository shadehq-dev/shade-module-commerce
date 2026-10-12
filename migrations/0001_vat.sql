ALTER TABLE "commerce_order_lines" ADD COLUMN "vat_rate" integer DEFAULT 21 NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "vat_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "vat" jsonb DEFAULT '[]'::jsonb NOT NULL;