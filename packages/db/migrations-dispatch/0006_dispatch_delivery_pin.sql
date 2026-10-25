ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "delivery_pin" text;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "pin_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "pin_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "pin_waived_at" timestamp with time zone;