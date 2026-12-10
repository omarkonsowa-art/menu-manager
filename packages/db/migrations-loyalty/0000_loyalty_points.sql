CREATE SCHEMA "loyalty";
--> statement-breakpoint
CREATE TABLE "loyalty"."entries" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"order_id" text,
	"kind" text NOT NULL,
	"points" integer NOT NULL,
	"day" text,
	"streak_days" integer,
	"multiplier_pct" integer,
	"expires_at" timestamp with time zone,
	"reason" text,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "loyalty"."programs" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"earn_rate_milli" integer DEFAULT 1000 NOT NULL,
	"streak_step_pct" integer DEFAULT 10 NOT NULL,
	"streak_max_pct" integer DEFAULT 150 NOT NULL,
	"redeem_points" integer DEFAULT 1000 NOT NULL,
	"redeem_value" integer DEFAULT 1000 NOT NULL,
	"min_redeem" integer DEFAULT 1000 NOT NULL,
	"expiry_months" integer DEFAULT 12,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "loyalty"."entries" ADD CONSTRAINT "entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."entries" ADD CONSTRAINT "entries_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."entries" ADD CONSTRAINT "entries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "core"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."programs" ADD CONSTRAINT "programs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "entries_customer_time" ON "loyalty"."entries" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "entries_customer_day" ON "loyalty"."entries" USING btree ("customer_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "entries_order_once" ON "loyalty"."entries" USING btree ("order_id","kind") WHERE "loyalty"."entries"."kind" in ('earn', 'reverse');