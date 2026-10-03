CREATE TABLE "scheduled_releases" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"source" jsonb NOT NULL,
	"change_hash" text NOT NULL,
	"approval_request_id" text,
	"self_approved" boolean DEFAULT false NOT NULL,
	"scheduled_by" text NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"publication_id" text,
	"cancelled_by" text,
	"ran_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scheduled_releases" ADD CONSTRAINT "scheduled_releases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_releases" ADD CONSTRAINT "scheduled_releases_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scheduled_releases_due" ON "scheduled_releases" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "scheduled_releases_branch" ON "scheduled_releases" USING btree ("branch_id","scheduled_at");