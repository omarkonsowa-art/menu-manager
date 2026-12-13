CREATE TABLE "loyalty"."challenges" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" jsonb NOT NULL,
	"description" jsonb NOT NULL,
	"icon" text DEFAULT '🎯' NOT NULL,
	"steps" jsonb NOT NULL,
	"branch_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"period" text DEFAULT 'once' NOT NULL,
	"min_level" integer DEFAULT 1 NOT NULL,
	"xp_reward" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "loyalty"."member_challenges" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"challenge_id" text NOT NULL,
	"period" text NOT NULL,
	"xp_awarded" integer DEFAULT 0 NOT NULL,
	"order_id" text,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "loyalty"."challenges" ADD CONSTRAINT "challenges_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" ADD CONSTRAINT "member_challenges_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" ADD CONSTRAINT "member_challenges_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" ADD CONSTRAINT "member_challenges_challenge_id_challenges_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "loyalty"."challenges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" ADD CONSTRAINT "member_challenges_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "core"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "challenges_org" ON "loyalty"."challenges" USING btree ("organization_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "member_challenges_once" ON "loyalty"."member_challenges" USING btree ("customer_id","challenge_id","period");--> statement-breakpoint
CREATE INDEX "member_challenges_customer" ON "loyalty"."member_challenges" USING btree ("customer_id","completed_at");