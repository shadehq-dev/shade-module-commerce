-- Indexes for published reads (SHADE's read and publish speed RP1, 17 November 2026), from `pnpm collections`: each
-- versions table gets the indexed and unique fields as plain indexes, its translations (locale, column) for them, and
-- each main table a unique index on published_version_id where it is set.
CREATE UNIQUE INDEX "commerce_categories_published_version_unique" ON "commerce_categories" USING btree ("published_version_id") WHERE "commerce_categories"."published_version_id" is not null;--> statement-breakpoint
CREATE INDEX "commerce_categories_versions_slug_idx" ON "commerce_categories_versions" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "commerce_categories_versions_locales_locale_slug_idx" ON "commerce_categories_versions_locales" USING btree ("locale","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_products_published_version_unique" ON "commerce_products" USING btree ("published_version_id") WHERE "commerce_products"."published_version_id" is not null;--> statement-breakpoint
CREATE INDEX "commerce_products_versions_title_idx" ON "commerce_products_versions" USING btree ("title");--> statement-breakpoint
CREATE INDEX "commerce_products_versions_slug_idx" ON "commerce_products_versions" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "commerce_products_versions_locales_locale_title_idx" ON "commerce_products_versions_locales" USING btree ("locale","title");--> statement-breakpoint
CREATE INDEX "commerce_products_versions_locales_locale_slug_idx" ON "commerce_products_versions_locales" USING btree ("locale","slug");