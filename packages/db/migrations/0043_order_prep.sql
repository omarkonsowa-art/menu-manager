CREATE TABLE "core"."order_prep" (
	"order_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"ready_at" timestamp with time zone,
	"handed_off_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."order_prep" ADD CONSTRAINT "order_prep_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "core"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."order_prep" ADD CONSTRAINT "order_prep_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."order_prep" ADD CONSTRAINT "order_prep_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "core"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_prep_branch" ON "core"."order_prep" USING btree ("branch_id");--> statement-breakpoint
-- One-off top-up (2026-12-13): existing Brand manager, Branch manager, Staff, Dispatcher and Dispatch supervisor
-- starter roles get the new right to receive and prepare the branch's orders. Starter roles made
-- from now on carry it already; later edits by Owners are never overridden again.
UPDATE "core"."roles" SET "capabilities" = "capabilities" || '["orders.prepare"]'::jsonb, "updated_at" = now()
WHERE "starter_key" IN ('brand_manager', 'branch_manager', 'staff', 'dispatcher', 'dispatch_supervisor') AND NOT ("capabilities" ? 'orders.prepare');
