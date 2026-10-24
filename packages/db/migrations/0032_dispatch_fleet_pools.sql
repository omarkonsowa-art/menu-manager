CREATE TABLE "dispatch"."fleet_pool_branches" (
	"pool_id" text NOT NULL,
	"branch_id" text NOT NULL,
	CONSTRAINT "fleet_pool_branches_pool_id_branch_id_pk" PRIMARY KEY("pool_id","branch_id")
);
--> statement-breakpoint
CREATE TABLE "dispatch"."fleet_pool_drivers" (
	"pool_id" text NOT NULL,
	"driver_id" text NOT NULL,
	CONSTRAINT "fleet_pool_drivers_pool_id_driver_id_pk" PRIMARY KEY("pool_id","driver_id")
);
--> statement-breakpoint
CREATE TABLE "dispatch"."fleet_pools" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"sharing_enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dispatch"."fleet_pool_branches" ADD CONSTRAINT "fleet_pool_branches_pool_id_fleet_pools_id_fk" FOREIGN KEY ("pool_id") REFERENCES "dispatch"."fleet_pools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."fleet_pool_branches" ADD CONSTRAINT "fleet_pool_branches_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "core"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."fleet_pool_drivers" ADD CONSTRAINT "fleet_pool_drivers_pool_id_fleet_pools_id_fk" FOREIGN KEY ("pool_id") REFERENCES "dispatch"."fleet_pools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."fleet_pool_drivers" ADD CONSTRAINT "fleet_pool_drivers_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."fleet_pools" ADD CONSTRAINT "fleet_pools_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fleet_pool_branches_branch" ON "dispatch"."fleet_pool_branches" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX "fleet_pool_drivers_driver" ON "dispatch"."fleet_pool_drivers" USING btree ("driver_id");--> statement-breakpoint
CREATE INDEX "fleet_pools_org" ON "dispatch"."fleet_pools" USING btree ("organization_id");