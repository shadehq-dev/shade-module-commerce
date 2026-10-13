ALTER TABLE "commerce_order_lines" ALTER COLUMN "vat_rate" SET DATA TYPE numeric(4, 1);--> statement-breakpoint
ALTER TABLE "commerce_order_lines" ALTER COLUMN "vat_rate" SET DEFAULT 21;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "vat_country" text DEFAULT 'NL' NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "reverse_charge" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "company" text;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "vat_number" text;