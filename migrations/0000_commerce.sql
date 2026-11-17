-- Every table of the commerce plugin, from scratch: generated from the tables in code when its migrations were
-- squashed into one baseline (SHADE's batch K0, 17 November 2026; until 0.1.0 there are no live instances, and the
-- history is squashed again just before it). A database migrated by the earlier history is refused.
CREATE TYPE "public"."commerce_invoice_kind" AS ENUM('invoice', 'credit');--> statement-breakpoint
CREATE TYPE "public"."commerce_order_status" AS ENUM('pending', 'paid', 'failed', 'expired', 'fulfilled', 'cancelled', 'refunded');--> statement-breakpoint
CREATE TYPE "public"."commerce_vat_kind" AS ENUM('standard', 'reduced');--> statement-breakpoint
CREATE TABLE "commerce_carts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_invoice_numbers" (
	"year" integer PRIMARY KEY NOT NULL,
	"last" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"kind" "commerce_invoice_kind" NOT NULL,
	"order_id" uuid NOT NULL,
	"credits" text,
	"total_cents" integer NOT NULL,
	"vat_cents" integer NOT NULL,
	"file_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_invoices_number_unique" UNIQUE("number"),
	CONSTRAINT "commerce_invoices_credits_check" CHECK (("commerce_invoices"."kind" = 'credit') = ("commerce_invoices"."credits" is not null))
);
--> statement-breakpoint
CREATE TABLE "commerce_order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"sku" text NOT NULL,
	"product_id" uuid,
	"title" text NOT NULL,
	"unit_cents" integer NOT NULL,
	"quantity" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"vat_rate" numeric(4, 1) DEFAULT 21 NOT NULL,
	CONSTRAINT "commerce_order_lines_check" CHECK ("commerce_order_lines"."quantity" > 0 and "commerce_order_lines"."total_cents" = "commerce_order_lines"."unit_cents" * "commerce_order_lines"."quantity")
);
--> statement-breakpoint
CREATE TABLE "commerce_order_numbers" (
	"year" integer PRIMARY KEY NOT NULL,
	"last" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"status" "commerce_order_status" DEFAULT 'pending' NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"shipping_address" jsonb NOT NULL,
	"locale" text,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"shipping_cents" integer DEFAULT 0 NOT NULL,
	"total_cents" integer NOT NULL,
	"vat_cents" integer DEFAULT 0 NOT NULL,
	"vat" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"vat_country" text DEFAULT 'NL' NOT NULL,
	"reverse_charge" boolean DEFAULT false NOT NULL,
	"company" text,
	"vat_number" text,
	"terms" jsonb,
	"refunded_cents" integer DEFAULT 0 NOT NULL,
	"payment_id" uuid,
	"oversold" boolean DEFAULT false NOT NULL,
	"ip_hash" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "commerce_orders_number_unique" UNIQUE("number"),
	CONSTRAINT "commerce_orders_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "commerce_orders_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "commerce_orders_amounts_check" CHECK ("commerce_orders"."total_cents" = "commerce_orders"."subtotal_cents" + "commerce_orders"."shipping_cents" and "commerce_orders"."refunded_cents" <= "commerce_orders"."total_cents"),
	CONSTRAINT "commerce_orders_paid_check" CHECK ("commerce_orders"."status" <> 'paid' or "commerce_orders"."paid_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "commerce_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"quantity" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"released_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "commerce_stock" (
	"sku" text PRIMARY KEY NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_stock_check" CHECK ("commerce_stock"."on_hand" >= 0 and "commerce_stock"."reserved" >= 0 and "commerce_stock"."reserved" <= "commerce_stock"."on_hand")
);
--> statement-breakpoint
CREATE TABLE "commerce_vat_rates" (
	"country" text NOT NULL,
	"kind" "commerce_vat_kind" NOT NULL,
	"rate" numeric(4, 1),
	"pending_rate" numeric(4, 1),
	"pending_from" date,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "commerce_vat_rates_country_kind_pk" PRIMARY KEY("country","kind"),
	CONSTRAINT "commerce_vat_rates_range_check" CHECK (("commerce_vat_rates"."rate" is null or "commerce_vat_rates"."rate" between 0 and 30) and ("commerce_vat_rates"."pending_rate" is null or "commerce_vat_rates"."pending_rate" between 0 and 30)),
	CONSTRAINT "commerce_vat_rates_pending_check" CHECK (("commerce_vat_rates"."pending_rate" is null) = ("commerce_vat_rates"."pending_from" is null))
);
--> statement-breakpoint
CREATE TABLE "commerce_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text,
	"slug" text,
	"description" text,
	"image_id" uuid,
	"status" "entry_status" DEFAULT 'draft' NOT NULL,
	"latest_version_id" uuid,
	"published_version_id" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "commerce_categories_slug_unique" UNIQUE("slug"),
	CONSTRAINT "commerce_categories_published_version" CHECK ("commerce_categories"."status" <> 'published' or "commerce_categories"."published_version_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "commerce_categories_locales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"locale" text NOT NULL,
	"parent_id" uuid NOT NULL,
	"title" text,
	"slug" text,
	"description" text
);
--> statement-breakpoint
CREATE TABLE "commerce_categories_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_note" text,
	"version_author_id" uuid,
	"version_created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"parent_id" uuid NOT NULL,
	"title" text,
	"slug" text,
	"description" text,
	"image_id" uuid
);
--> statement-breakpoint
CREATE TABLE "commerce_categories_versions_locales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"locale" text NOT NULL,
	"parent_id" uuid NOT NULL,
	"title" text,
	"slug" text,
	"description" text
);
--> statement-breakpoint
CREATE TABLE "commerce_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text,
	"slug" text,
	"description" jsonb,
	"category_id" uuid,
	"vat_rate" text,
	"seo_title" text,
	"seo_description" text,
	"status" "entry_status" DEFAULT 'draft' NOT NULL,
	"latest_version_id" uuid,
	"published_version_id" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "commerce_products_slug_unique" UNIQUE("slug"),
	CONSTRAINT "commerce_products_published_version" CHECK ("commerce_products"."status" <> 'published' or "commerce_products"."published_version_id" is not null),
	CONSTRAINT "commerce_products_vat_rate_check" CHECK ("commerce_products"."vat_rate" in ('21', '9', '0'))
);
--> statement-breakpoint
CREATE TABLE "commerce_products_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"position" integer NOT NULL,
	"parent_id" uuid NOT NULL,
	"image_id" uuid
);
--> statement-breakpoint
CREATE TABLE "commerce_products_locales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"locale" text NOT NULL,
	"parent_id" uuid NOT NULL,
	"title" text,
	"slug" text,
	"description" jsonb,
	"seo_title" text,
	"seo_description" text
);
--> statement-breakpoint
CREATE TABLE "commerce_products_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"position" integer NOT NULL,
	"parent_id" uuid NOT NULL,
	"sku" text,
	"label" text,
	"price_cents" integer,
	"compare_at_cents" integer,
	"track_stock" boolean DEFAULT false NOT NULL,
	"weight_grams" integer
);
--> statement-breakpoint
CREATE TABLE "commerce_products_variants_locales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"locale" text NOT NULL,
	"parent_id" uuid NOT NULL,
	"label" text
);
--> statement-breakpoint
CREATE TABLE "commerce_products_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_note" text,
	"version_author_id" uuid,
	"version_created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"parent_id" uuid NOT NULL,
	"title" text,
	"slug" text,
	"description" jsonb,
	"category_id" uuid,
	"vat_rate" text,
	"seo_title" text,
	"seo_description" text
);
--> statement-breakpoint
CREATE TABLE "commerce_products_versions_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"position" integer NOT NULL,
	"parent_id" uuid NOT NULL,
	"image_id" uuid
);
--> statement-breakpoint
CREATE TABLE "commerce_products_versions_locales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"locale" text NOT NULL,
	"parent_id" uuid NOT NULL,
	"title" text,
	"slug" text,
	"description" jsonb,
	"seo_title" text,
	"seo_description" text
);
--> statement-breakpoint
CREATE TABLE "commerce_products_versions_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"position" integer NOT NULL,
	"parent_id" uuid NOT NULL,
	"sku" text,
	"label" text,
	"price_cents" integer,
	"compare_at_cents" integer,
	"track_stock" boolean DEFAULT false NOT NULL,
	"weight_grams" integer
);
--> statement-breakpoint
CREATE TABLE "commerce_products_versions_variants_locales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"locale" text NOT NULL,
	"parent_id" uuid NOT NULL,
	"label" text
);
--> statement-breakpoint
ALTER TABLE "commerce_invoices" ADD CONSTRAINT "commerce_invoices_order_id_commerce_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_order_lines" ADD CONSTRAINT "commerce_order_lines_order_id_commerce_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_updated_by_team_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_reservations" ADD CONSTRAINT "commerce_reservations_order_id_commerce_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_vat_rates" ADD CONSTRAINT "commerce_vat_rates_updated_by_team_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_latest_version_id_commerce_categories_versions_id_fk" FOREIGN KEY ("latest_version_id") REFERENCES "public"."commerce_categories_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_published_version_id_commerce_categories_versions_id_fk" FOREIGN KEY ("published_version_id") REFERENCES "public"."commerce_categories_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_created_by_team_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_updated_by_team_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_locales" ADD CONSTRAINT "commerce_categories_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_versions" ADD CONSTRAINT "commerce_categories_versions_version_author_id_team_members_id_fk" FOREIGN KEY ("version_author_id") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_versions" ADD CONSTRAINT "commerce_categories_versions_parent_id_commerce_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_versions" ADD CONSTRAINT "commerce_categories_versions_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_versions_locales" ADD CONSTRAINT "commerce_categories_versions_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_categories_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_category_id_commerce_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."commerce_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_latest_version_id_commerce_products_versions_id_fk" FOREIGN KEY ("latest_version_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_published_version_id_commerce_products_versions_id_fk" FOREIGN KEY ("published_version_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_created_by_team_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_updated_by_team_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_images" ADD CONSTRAINT "commerce_products_images_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_images" ADD CONSTRAINT "commerce_products_images_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_locales" ADD CONSTRAINT "commerce_products_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_variants" ADD CONSTRAINT "commerce_products_variants_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_variants_locales" ADD CONSTRAINT "commerce_products_variants_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions" ADD CONSTRAINT "commerce_products_versions_version_author_id_team_members_id_fk" FOREIGN KEY ("version_author_id") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions" ADD CONSTRAINT "commerce_products_versions_parent_id_commerce_products_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions" ADD CONSTRAINT "commerce_products_versions_category_id_commerce_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."commerce_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_images" ADD CONSTRAINT "commerce_products_versions_images_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_images" ADD CONSTRAINT "commerce_products_versions_images_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_locales" ADD CONSTRAINT "commerce_products_versions_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_variants" ADD CONSTRAINT "commerce_products_versions_variants_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_variants_locales" ADD CONSTRAINT "commerce_products_versions_variants_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_versions_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_carts_updated_idx" ON "commerce_carts" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "commerce_invoices_order_idx" ON "commerce_invoices" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_invoices_one_invoice_idx" ON "commerce_invoices" USING btree ("order_id") WHERE "commerce_invoices"."kind" = 'invoice';--> statement-breakpoint
CREATE INDEX "commerce_order_lines_order_idx" ON "commerce_order_lines" USING btree ("order_id","position");--> statement-breakpoint
CREATE INDEX "commerce_orders_status_idx" ON "commerce_orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "commerce_orders_created_at_idx" ON "commerce_orders" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "commerce_orders_email_idx" ON "commerce_orders" USING btree (lower(trim("email")));--> statement-breakpoint
CREATE INDEX "commerce_reservations_open_idx" ON "commerce_reservations" USING btree ("expires_at") WHERE "commerce_reservations"."consumed_at" is null and "commerce_reservations"."released_at" is null;--> statement-breakpoint
CREATE INDEX "commerce_categories_status_idx" ON "commerce_categories" USING btree ("status");--> statement-breakpoint
CREATE INDEX "commerce_categories_updated_at_idx" ON "commerce_categories" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_categories_locales_parent_locale_unique" ON "commerce_categories_locales" USING btree ("parent_id","locale");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_categories_locales_locale_slug_unique" ON "commerce_categories_locales" USING btree ("locale","slug");--> statement-breakpoint
CREATE INDEX "commerce_categories_versions_parent_idx" ON "commerce_categories_versions" USING btree ("parent_id","version_created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_categories_versions_locales_parent_locale_unique" ON "commerce_categories_versions_locales" USING btree ("parent_id","locale");--> statement-breakpoint
CREATE INDEX "commerce_products_title_idx" ON "commerce_products" USING btree ("title");--> statement-breakpoint
CREATE INDEX "commerce_products_status_idx" ON "commerce_products" USING btree ("status");--> statement-breakpoint
CREATE INDEX "commerce_products_updated_at_idx" ON "commerce_products" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "commerce_products_images_parent_idx" ON "commerce_products_images" USING btree ("parent_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_products_locales_parent_locale_unique" ON "commerce_products_locales" USING btree ("parent_id","locale");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_products_locales_locale_slug_unique" ON "commerce_products_locales" USING btree ("locale","slug");--> statement-breakpoint
CREATE INDEX "commerce_products_variants_parent_idx" ON "commerce_products_variants" USING btree ("parent_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_products_variants_locales_parent_locale_unique" ON "commerce_products_variants_locales" USING btree ("parent_id","locale");--> statement-breakpoint
CREATE INDEX "commerce_products_versions_parent_idx" ON "commerce_products_versions" USING btree ("parent_id","version_created_at");--> statement-breakpoint
CREATE INDEX "commerce_products_versions_images_parent_idx" ON "commerce_products_versions_images" USING btree ("parent_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_products_versions_locales_parent_locale_unique" ON "commerce_products_versions_locales" USING btree ("parent_id","locale");--> statement-breakpoint
CREATE INDEX "commerce_products_versions_variants_parent_idx" ON "commerce_products_versions_variants" USING btree ("parent_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_products_versions_variants_locales_parent_loc_d6a94896" ON "commerce_products_versions_variants_locales" USING btree ("parent_id","locale");