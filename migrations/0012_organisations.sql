CREATE TABLE "commerce_organisation_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organisation_id" uuid NOT NULL,
	"label" text NOT NULL,
	"name" text NOT NULL,
	"address" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "organisation_id" uuid;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "organisation_name" text;--> statement-breakpoint
ALTER TABLE "commerce_organisation_addresses" ADD CONSTRAINT "commerce_organisation_addresses_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_organisation_addresses_organisation_id_idx" ON "commerce_organisation_addresses" USING btree ("organisation_id");--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_orders_organisation_id_idx" ON "commerce_orders" USING btree ("organisation_id");--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_organisation_check" CHECK (("commerce_orders"."organisation_id" is null) or ("commerce_orders"."organisation_name" is not null));