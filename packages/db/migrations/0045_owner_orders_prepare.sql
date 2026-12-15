-- Owners get "orders.prepare" (Incoming orders) too. 0043 gave it to the other starter roles; the
-- locked Owner role only picks up new capabilities when someone opens Team & Roles, so on an
-- organization nobody did, Owners saw no Incoming orders link.
UPDATE "core"."roles" SET "capabilities" = "capabilities" || '["orders.prepare"]'::jsonb, "updated_at" = now()
WHERE "starter_key" = 'owner' AND NOT ("capabilities" ? 'orders.prepare');
