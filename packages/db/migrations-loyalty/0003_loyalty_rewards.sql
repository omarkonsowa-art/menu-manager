CREATE TABLE "loyalty"."redemptions" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"reward_id" text,
	"reward" jsonb NOT NULL,
	"tokens" integer NOT NULL,
	"lots" jsonb NOT NULL,
	"state" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"order_id" text,
	"code" text NOT NULL,
	"reserved_until" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "loyalty"."rewards" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" jsonb NOT NULL,
	"description" jsonb NOT NULL,
	"tokens" integer NOT NULL,
	"value_minor" integer NOT NULL,
	"cost_minor" integer DEFAULT 0 NOT NULL,
	"product_id" text,
	"min_order_minor" integer DEFAULT 0 NOT NULL,
	"min_level" integer DEFAULT 1 NOT NULL,
	"per_guest_limit" integer,
	"stock" integer,
	"status" text DEFAULT 'draft' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" ADD CONSTRAINT "redemptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" ADD CONSTRAINT "redemptions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" ADD CONSTRAINT "redemptions_reward_id_rewards_id_fk" FOREIGN KEY ("reward_id") REFERENCES "loyalty"."rewards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" ADD CONSTRAINT "redemptions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "core"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."rewards" ADD CONSTRAINT "rewards_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "redemptions_idempotency" ON "loyalty"."redemptions" USING btree ("customer_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "redemptions_customer_state" ON "loyalty"."redemptions" USING btree ("customer_id","state");--> statement-breakpoint
CREATE INDEX "redemptions_org_code" ON "loyalty"."redemptions" USING btree ("organization_id","code");--> statement-breakpoint
CREATE INDEX "rewards_org" ON "loyalty"."rewards" USING btree ("organization_id","status");