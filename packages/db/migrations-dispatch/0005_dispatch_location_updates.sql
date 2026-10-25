CREATE TABLE "dispatch"."location_updates" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dispatch"."location_updates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"delivery_task_id" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"accuracy_m" double precision,
	"meters_moved" double precision,
	"state" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "dropoff_lat" double precision;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "dropoff_lng" double precision;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "instructions" jsonb;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD COLUMN "customer_coming_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dispatch"."location_updates" ADD CONSTRAINT "location_updates_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."location_updates" ADD CONSTRAINT "location_updates_delivery_task_id_delivery_tasks_id_fk" FOREIGN KEY ("delivery_task_id") REFERENCES "dispatch"."delivery_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "location_updates_task" ON "dispatch"."location_updates" USING btree ("delivery_task_id","created_at");