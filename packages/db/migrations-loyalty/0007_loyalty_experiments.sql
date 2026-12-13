CREATE TABLE "loyalty"."experiments" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"note" text,
	"config" jsonb NOT NULL,
	"share_bp" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"config_version" integer,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "loyalty"."config_versions" ADD COLUMN "experiment_id" text;--> statement-breakpoint
ALTER TABLE "loyalty"."experiments" ADD CONSTRAINT "experiments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "experiments_org" ON "loyalty"."experiments" USING btree ("organization_id","status");