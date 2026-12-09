-- One-off top-up (Omar, 2026-12-09): existing Dispatcher and Dispatch supervisor starter roles get the
-- new Core rights to take phone and WhatsApp orders and look up customers. Starter roles made from now
-- on carry them already; later edits by Owners are never overridden again.
UPDATE "core"."roles" SET "capabilities" = "capabilities" || '["orders.take"]'::jsonb, "updated_at" = now()
WHERE "starter_key" IN ('dispatcher', 'dispatch_supervisor') AND NOT ("capabilities" ? 'orders.take');
--> statement-breakpoint
UPDATE "core"."roles" SET "capabilities" = "capabilities" || '["customers.view"]'::jsonb, "updated_at" = now()
WHERE "starter_key" IN ('dispatcher', 'dispatch_supervisor') AND NOT ("capabilities" ? 'customers.view');
