CREATE TYPE "public"."commerce_order_status" AS ENUM('pending', 'paid', 'failed', 'expired', 'fulfilled', 'cancelled', 'refunded');--> statement-breakpoint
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
	"refunded_cents" integer DEFAULT 0 NOT NULL,
	"payment_id" uuid,
	"oversold" boolean DEFAULT false NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "commerce_orders_number_unique" UNIQUE("number"),
	CONSTRAINT "commerce_orders_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "commerce_orders_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "commerce_orders_amounts_check" CHECK ("commerce_orders"."total_cents" = "commerce_orders"."subtotal_cents" + "commerce_orders"."shipping_cents" and "commerce_orders"."refunded_cents" <= "commerce_orders"."total_cents")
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
ALTER TABLE "commerce_order_lines" ADD CONSTRAINT "commerce_order_lines_order_id_commerce_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_reservations" ADD CONSTRAINT "commerce_reservations_order_id_commerce_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_order_lines_order_idx" ON "commerce_order_lines" USING btree ("order_id","position");--> statement-breakpoint
CREATE INDEX "commerce_orders_status_idx" ON "commerce_orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "commerce_orders_created_at_idx" ON "commerce_orders" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "commerce_orders_email_idx" ON "commerce_orders" USING btree ("email");--> statement-breakpoint
CREATE INDEX "commerce_reservations_open_idx" ON "commerce_reservations" USING btree ("expires_at") WHERE "commerce_reservations"."consumed_at" is null and "commerce_reservations"."released_at" is null;