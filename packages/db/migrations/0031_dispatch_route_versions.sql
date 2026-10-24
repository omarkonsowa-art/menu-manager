CREATE TABLE "dispatch"."route_versions" (
	"run_id" text NOT NULL,
	"version" integer NOT NULL,
	"stops" jsonb NOT NULL,
	"change" text NOT NULL,
	"reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "route_versions_run_id_version_pk" PRIMARY KEY("run_id","version")
);
--> statement-breakpoint
ALTER TABLE "dispatch"."route_versions" ADD CONSTRAINT "route_versions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "dispatch"."runs"("id") ON DELETE cascade ON UPDATE no action;