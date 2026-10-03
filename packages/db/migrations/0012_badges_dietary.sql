ALTER TABLE "products" ADD COLUMN "badges" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "dietary" jsonb DEFAULT '[]'::jsonb NOT NULL;