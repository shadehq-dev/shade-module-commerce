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
	CONSTRAINT "commerce_categories_slug_unique" UNIQUE("slug")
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
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_latest_version_id_commerce_categories_versions_id_fk" FOREIGN KEY ("latest_version_id") REFERENCES "public"."commerce_categories_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_published_version_id_commerce_categories_versions_id_fk" FOREIGN KEY ("published_version_id") REFERENCES "public"."commerce_categories_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_locales" ADD CONSTRAINT "commerce_categories_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_versions" ADD CONSTRAINT "commerce_categories_versions_version_author_id_users_id_fk" FOREIGN KEY ("version_author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_versions" ADD CONSTRAINT "commerce_categories_versions_parent_id_commerce_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_versions" ADD CONSTRAINT "commerce_categories_versions_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_categories_versions_locales" ADD CONSTRAINT "commerce_categories_versions_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_categories_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_category_id_commerce_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."commerce_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_latest_version_id_commerce_products_versions_id_fk" FOREIGN KEY ("latest_version_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_published_version_id_commerce_products_versions_id_fk" FOREIGN KEY ("published_version_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_images" ADD CONSTRAINT "commerce_products_images_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_images" ADD CONSTRAINT "commerce_products_images_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_locales" ADD CONSTRAINT "commerce_products_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_variants" ADD CONSTRAINT "commerce_products_variants_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_variants_locales" ADD CONSTRAINT "commerce_products_variants_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions" ADD CONSTRAINT "commerce_products_versions_version_author_id_users_id_fk" FOREIGN KEY ("version_author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions" ADD CONSTRAINT "commerce_products_versions_parent_id_commerce_products_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions" ADD CONSTRAINT "commerce_products_versions_category_id_commerce_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."commerce_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_images" ADD CONSTRAINT "commerce_products_versions_images_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_images" ADD CONSTRAINT "commerce_products_versions_images_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_locales" ADD CONSTRAINT "commerce_products_versions_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_variants" ADD CONSTRAINT "commerce_products_versions_variants_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_products_versions_variants_locales" ADD CONSTRAINT "commerce_products_versions_variants_locales_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."commerce_products_versions_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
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