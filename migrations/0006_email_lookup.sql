DROP INDEX "commerce_orders_email_idx";--> statement-breakpoint
CREATE INDEX "commerce_orders_email_idx" ON "commerce_orders" USING btree (lower(trim("email")));