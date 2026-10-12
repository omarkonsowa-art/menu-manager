CREATE TABLE "design_schedules" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"brand_id" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"design" jsonb NOT NULL,
	"branch_ids" jsonb NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone,
	"scheduled_by" text NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"version" integer,
	"previous" jsonb,
	"reason" text DEFAULT '' NOT NULL,
	"cancelled_by" text,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "design_schedules" ADD CONSTRAINT "design_schedules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_schedules" ADD CONSTRAINT "design_schedules_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE no action ON UPDATE no action;