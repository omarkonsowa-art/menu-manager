CREATE TABLE "banners" (
	"id" text PRIMARY KEY NOT NULL,
	"brand_id" text NOT NULL,
	"branch_ids" jsonb NOT NULL,
	"kicker" jsonb NOT NULL,
	"headline" jsonb NOT NULL,
	"meta" jsonb NOT NULL,
	"badge" text DEFAULT '' NOT NULL,
	"image_url" text,
	"style" text DEFAULT 'highlight' NOT NULL,
	"category_id" text,
	"promotion_id" text,
	"schedule" jsonb,
	"sort" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "design" jsonb;--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "design_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "banners" ADD CONSTRAINT "banners_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE no action ON UPDATE no action;