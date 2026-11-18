-- Orders stop keeping the address given at checkout (SHADE decision 0053 point 6, batch C12b, 18 November 2026):
-- 0006 refers to core's contact instead. Two steps, so drizzle-kit never asks whether this is a rename.
DROP INDEX "commerce_orders_email_idx";--> statement-breakpoint
ALTER TABLE "commerce_orders" DROP COLUMN "email";