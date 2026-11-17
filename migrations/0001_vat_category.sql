ALTER TABLE "commerce_products" DROP CONSTRAINT "commerce_products_vat_rate_check";--> statement-breakpoint
ALTER TABLE "commerce_products" DROP COLUMN "vat_rate";--> statement-breakpoint
ALTER TABLE "commerce_products_versions" DROP COLUMN "vat_rate";--> statement-breakpoint
ALTER TABLE "commerce_products" ADD COLUMN "vat_category" text;--> statement-breakpoint
ALTER TABLE "commerce_products_versions" ADD COLUMN "vat_category" text;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_vat_category_check" CHECK ("commerce_products"."vat_category" in ('standard', 'reduced', 'zero'));