-- A keyed hash of the IP each checkout came from (never the IP): at most three unpaid orders per IP and per email
-- address (security review S2).
ALTER TABLE "commerce_orders" ADD COLUMN "ip_hash" text;
