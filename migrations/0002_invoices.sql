CREATE TYPE "public"."commerce_invoice_kind" AS ENUM('invoice', 'credit');--> statement-breakpoint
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
ALTER TABLE "commerce_invoices" ADD CONSTRAINT "commerce_invoices_order_id_commerce_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_invoices_order_idx" ON "commerce_invoices" USING btree ("order_id","created_at");