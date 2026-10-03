ALTER TABLE "branches" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "whatsapp" text;--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "branch_picker" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "picker_token" text;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_picker_token_unique" UNIQUE("picker_token");