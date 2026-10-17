CREATE TABLE "place_codes" (
	"token" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"branch_ids" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "place_codes" ADD CONSTRAINT "place_codes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;