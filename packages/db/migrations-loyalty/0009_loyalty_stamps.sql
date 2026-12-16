CREATE TABLE "loyalty"."member_stamps" (
	"program_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"number" integer NOT NULL,
	"stamp_id" text,
	"order_id" text,
	"completed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "member_stamps_program_id_customer_id_number_pk" PRIMARY KEY("program_id","customer_id","number")
);
--> statement-breakpoint
CREATE TABLE "loyalty"."stamps" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"name" jsonb NOT NULL,
	"art" text NOT NULL,
	"reveal_order" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "loyalty"."members" ADD COLUMN "stamp_pieces" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."member_stamps" ADD CONSTRAINT "member_stamps_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."member_stamps" ADD CONSTRAINT "member_stamps_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."member_stamps" ADD CONSTRAINT "member_stamps_stamp_id_stamps_id_fk" FOREIGN KEY ("stamp_id") REFERENCES "loyalty"."stamps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."stamps" ADD CONSTRAINT "stamps_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stamps_program" ON "loyalty"."stamps" USING btree ("program_id","status");