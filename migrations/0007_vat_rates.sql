CREATE TYPE "public"."commerce_vat_kind" AS ENUM('standard', 'reduced');--> statement-breakpoint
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
ALTER TABLE "commerce_vat_rates" ADD CONSTRAINT "commerce_vat_rates_updated_by_team_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;