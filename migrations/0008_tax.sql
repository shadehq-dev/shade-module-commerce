DROP TABLE "commerce_vat_rates" CASCADE;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "vat_number_check" text;--> statement-breakpoint
DROP TYPE "public"."commerce_vat_kind";