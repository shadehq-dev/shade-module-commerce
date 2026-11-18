-- Orders refer to core's contact of the address given at checkout (SHADE decision 0053 point 6, batch C12b); on
-- delete restrict, so an order the law keeps keeps its contact.
ALTER TABLE "commerce_orders" ADD COLUMN "contact_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_orders_contact_id_idx" ON "commerce_orders" USING btree ("contact_id");