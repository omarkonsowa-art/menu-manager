CREATE TABLE "core"."saved_cards" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"provider" text NOT NULL,
	"token" text NOT NULL,
	"brand" text,
	"last4" text NOT NULL,
	"exp_month" integer,
	"exp_year" integer,
	"last_used_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."payments" ADD COLUMN "refunded" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."payments" ADD COLUMN "refunds" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."saved_cards" ADD CONSTRAINT "saved_cards_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."saved_cards" ADD CONSTRAINT "saved_cards_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_cards_token" ON "core"."saved_cards" USING btree ("provider","customer_id","token");--> statement-breakpoint
CREATE INDEX "saved_cards_customer" ON "core"."saved_cards" USING btree ("customer_id");--> statement-breakpoint
-- Refunding online payments is a new right, given to Owners only (others get it from an Owner in
-- Team & Roles). The locked Owner role only picks up new capabilities when Team & Roles is opened,
-- so top it up here (see 0045).
UPDATE "core"."roles" SET "capabilities" = "capabilities" || '["orders.refund"]'::jsonb, "updated_at" = now()
WHERE "starter_key" = 'owner' AND NOT ("capabilities" ? 'orders.refund');
