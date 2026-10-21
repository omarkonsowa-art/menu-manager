CREATE TABLE "channel_prices" (
	"branch_id" text NOT NULL,
	"channel" text NOT NULL,
	"product_id" text NOT NULL,
	"option_id" text DEFAULT '' NOT NULL,
	"price" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_prices_branch_id_channel_product_id_option_id_pk" PRIMARY KEY("branch_id","channel","product_id","option_id")
);
--> statement-breakpoint
CREATE TABLE "pos_files" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"pos" text NOT NULL,
	"file_name" text NOT NULL,
	"file_hash" text NOT NULL,
	"file_key" text NOT NULL,
	"uploaded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pos_price_lists" (
	"organization_id" text NOT NULL,
	"pos" text NOT NULL,
	"list_id" text NOT NULL,
	"name" text NOT NULL,
	"branch_id" text,
	"channel" text DEFAULT 'dine_in' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_price_lists_organization_id_pos_list_id_pk" PRIMARY KEY("organization_id","pos","list_id")
);
--> statement-breakpoint
ALTER TABLE "options" ADD COLUMN "pos_ref" text;--> statement-breakpoint
ALTER TABLE "channel_prices" ADD CONSTRAINT "channel_prices_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_prices" ADD CONSTRAINT "channel_prices_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_files" ADD CONSTRAINT "pos_files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_price_lists" ADD CONSTRAINT "pos_price_lists_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_price_lists" ADD CONSTRAINT "pos_price_lists_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pos_files_org_time" ON "pos_files" USING btree ("organization_id","pos","created_at");