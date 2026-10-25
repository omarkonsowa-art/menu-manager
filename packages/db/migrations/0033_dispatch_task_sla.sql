ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "sla_target_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "sla_warning_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "sla_critical_at" timestamp with time zone;