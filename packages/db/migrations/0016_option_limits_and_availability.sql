CREATE TABLE "branch_option_availability" (
	"branch_id" text NOT NULL,
	"option_id" text NOT NULL,
	"availability" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branch_option_availability_branch_id_option_id_pk" PRIMARY KEY("branch_id","option_id")
);
--> statement-breakpoint
ALTER TABLE "option_groups" ADD COLUMN "min_choices" integer;--> statement-breakpoint
ALTER TABLE "option_groups" ADD COLUMN "max_choices" integer;--> statement-breakpoint
ALTER TABLE "branch_option_availability" ADD CONSTRAINT "branch_option_availability_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_option_availability" ADD CONSTRAINT "branch_option_availability_option_id_options_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."options"("id") ON DELETE cascade ON UPDATE no action;