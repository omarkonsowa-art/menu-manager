ALTER TABLE "branch_products" ADD COLUMN "sold_out_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "wifi_name" text;--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "wifi_password" text;--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "hours_en" text;--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "hours_ar" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_secret" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_last_step" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "recovery_codes" jsonb;--> statement-breakpoint
CREATE INDEX "branch_products_sold_out_until" ON "branch_products" USING btree ("sold_out_until");