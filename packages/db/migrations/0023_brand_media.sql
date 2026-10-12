CREATE TABLE "brand_media" (
	"id" text PRIMARY KEY NOT NULL,
	"brand_id" text NOT NULL,
	"folder" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"path" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"bytes" integer NOT NULL,
	"uploaded_by" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "brand_media" ADD CONSTRAINT "brand_media_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brand_media_brand_path" ON "brand_media" USING btree ("brand_id","path");