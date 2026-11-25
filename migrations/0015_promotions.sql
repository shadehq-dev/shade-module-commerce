CREATE TYPE "public"."commerce_promotion_kind" AS ENUM('percent', 'amount', 'free-shipping');--> statement-breakpoint
CREATE TYPE "public"."commerce_promotion_scope" AS ENUM('all', 'categories', 'skus');--> statement-breakpoint
CREATE TYPE "public"."commerce_promotion_trigger" AS ENUM('automatic', 'code');--> statement-breakpoint
CREATE TABLE "commerce_order_discounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"promotion_id" uuid,
	"name" text NOT NULL,
	"kind" "commerce_promotion_kind" NOT NULL,
	"code" text,
	"goods_cents" integer DEFAULT 0 NOT NULL,
	"shipping_cents" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "commerce_order_discounts_check" CHECK ("commerce_order_discounts"."goods_cents" >= 0 and "commerce_order_discounts"."shipping_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "commerce_price_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sku" text NOT NULL,
	"product_id" uuid NOT NULL,
	"price_cents" integer NOT NULL,
	"from" timestamp with time zone NOT NULL,
	"to" timestamp with time zone,
	CONSTRAINT "commerce_price_history_check" CHECK ("commerce_price_history"."price_cents" >= 0 and ("commerce_price_history"."to" is null or "commerce_price_history"."to" >= "commerce_price_history"."from"))
);
--> statement-breakpoint
CREATE TABLE "commerce_promotions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" "commerce_promotion_kind" NOT NULL,
	"trigger" "commerce_promotion_trigger" NOT NULL,
	"percent" integer,
	"amount_cents" integer,
	"scope" "commerce_promotion_scope" DEFAULT 'all' NOT NULL,
	"category_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skus" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"minimum_cents" integer,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"combines" boolean DEFAULT false NOT NULL,
	"codes_issued" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "commerce_promotions_kind_check" CHECK (("commerce_promotions"."kind" <> 'percent' or "commerce_promotions"."percent" between 1 and 100) and ("commerce_promotions"."kind" <> 'amount' or "commerce_promotions"."amount_cents" > 0)),
	CONSTRAINT "commerce_promotions_dates_check" CHECK ("commerce_promotions"."ends_at" is null or "commerce_promotions"."ends_at" > "commerce_promotions"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "commerce_carts" ADD COLUMN "code" text;--> statement-breakpoint
ALTER TABLE "commerce_order_lines" ADD COLUMN "discount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_order_discounts" ADD CONSTRAINT "commerce_order_discounts_order_id_commerce_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_order_discounts" ADD CONSTRAINT "commerce_order_discounts_promotion_id_commerce_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."commerce_promotions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_promotions" ADD CONSTRAINT "commerce_promotions_updated_by_team_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_order_discounts_order_idx" ON "commerce_order_discounts" USING btree ("order_id","position");--> statement-breakpoint
CREATE INDEX "commerce_order_discounts_promotion_idx" ON "commerce_order_discounts" USING btree ("promotion_id");--> statement-breakpoint
CREATE INDEX "commerce_price_history_sku_idx" ON "commerce_price_history" USING btree ("sku","from");--> statement-breakpoint
CREATE INDEX "commerce_price_history_product_idx" ON "commerce_price_history" USING btree ("product_id") WHERE "commerce_price_history"."to" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_price_history_open_idx" ON "commerce_price_history" USING btree ("sku") WHERE "commerce_price_history"."to" is null;--> statement-breakpoint
CREATE INDEX "commerce_promotions_running_idx" ON "commerce_promotions" USING btree ("trigger","starts_at","ends_at");--> statement-breakpoint
ALTER TABLE "commerce_products_variants" DROP COLUMN "compare_at_cents";--> statement-breakpoint
ALTER TABLE "commerce_products_versions_variants" DROP COLUMN "compare_at_cents";--> statement-breakpoint
ALTER TABLE "commerce_order_lines" ADD CONSTRAINT "commerce_order_lines_discount_check" CHECK ("commerce_order_lines"."discount_cents" >= 0 and "commerce_order_lines"."discount_cents" <= "commerce_order_lines"."total_cents");