ALTER TYPE "public"."commerce_order_status" ADD VALUE 'awaiting-approval' BEFORE 'pending';--> statement-breakpoint
CREATE TABLE "commerce_organisation_settings" (
	"organisation_id" uuid PRIMARY KEY NOT NULL,
	"approval_above_cents" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_organisation_settings_amount_check" CHECK ("commerce_organisation_settings"."approval_above_cents" is null or "commerce_organisation_settings"."approval_above_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
ALTER TABLE "commerce_organisation_settings" ADD CONSTRAINT "commerce_organisation_settings_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;