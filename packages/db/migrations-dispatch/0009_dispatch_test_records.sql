CREATE TABLE "dispatch"."test_records" (
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "test_records_kind_entity_id_pk" PRIMARY KEY("kind","entity_id")
);
--> statement-breakpoint
ALTER TABLE "dispatch"."test_records" ADD CONSTRAINT "test_records_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."test_records" ADD CONSTRAINT "test_records_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "core"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "test_records_branch" ON "dispatch"."test_records" USING btree ("branch_id","kind");