CREATE TABLE "pos_code_aliases" (
	"organization_id" text NOT NULL,
	"pos" text NOT NULL,
	"code" text NOT NULL,
	"kept_code" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_code_aliases_organization_id_pos_code_pk" PRIMARY KEY("organization_id","pos","code")
);
--> statement-breakpoint
ALTER TABLE "pos_code_aliases" ADD CONSTRAINT "pos_code_aliases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE no action ON UPDATE no action;