CREATE SCHEMA "dispatch";
--> statement-breakpoint
CREATE TABLE "dispatch"."assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"delivery_task_id" text NOT NULL,
	"run_id" text NOT NULL,
	"driver_id" text NOT NULL,
	"state" text NOT NULL,
	"created_by" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."delivery_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"order_id" text NOT NULL,
	"delivery_state" text DEFAULT 'planning' NOT NULL,
	"kitchen_state" text DEFAULT 'queued' NOT NULL,
	"predicted_ready_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"picked_up_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"cod_amount" integer DEFAULT 0 NOT NULL,
	"capacity_units" integer DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."driver_branches" (
	"driver_id" text NOT NULL,
	"branch_id" text NOT NULL,
	CONSTRAINT "driver_branches_driver_id_branch_id_pk" PRIMARY KEY("driver_id","branch_id")
);
--> statement-breakpoint
CREATE TABLE "dispatch"."driver_locations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dispatch"."driver_locations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"driver_id" text NOT NULL,
	"shift_id" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"accuracy_m" double precision,
	"heading" double precision,
	"speed_kmh" double precision,
	"recorded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."drivers" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"staff_id" text NOT NULL,
	"home_branch_id" text NOT NULL,
	"capacity_units" integer DEFAULT 4 NOT NULL,
	"cod_limit" integer,
	"vehicle" text DEFAULT 'motorbike' NOT NULL,
	"employment" text DEFAULT 'employee' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."runs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"driver_id" text NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."shifts" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"driver_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"state" text DEFAULT 'on_shift' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."stops" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"kind" text NOT NULL,
	"branch_id" text,
	"delivery_task_id" text,
	"arrived_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "dispatch"."assignments" ADD CONSTRAINT "assignments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."assignments" ADD CONSTRAINT "assignments_delivery_task_id_delivery_tasks_id_fk" FOREIGN KEY ("delivery_task_id") REFERENCES "dispatch"."delivery_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."assignments" ADD CONSTRAINT "assignments_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "dispatch"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."assignments" ADD CONSTRAINT "assignments_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD CONSTRAINT "delivery_tasks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD CONSTRAINT "delivery_tasks_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."delivery_tasks" ADD CONSTRAINT "delivery_tasks_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "core"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."driver_branches" ADD CONSTRAINT "driver_branches_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."driver_branches" ADD CONSTRAINT "driver_branches_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."driver_locations" ADD CONSTRAINT "driver_locations_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."driver_locations" ADD CONSTRAINT "driver_locations_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "dispatch"."shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."drivers" ADD CONSTRAINT "drivers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."drivers" ADD CONSTRAINT "drivers_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "core"."staff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."drivers" ADD CONSTRAINT "drivers_home_branch_id_branches_id_fk" FOREIGN KEY ("home_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."runs" ADD CONSTRAINT "runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."runs" ADD CONSTRAINT "runs_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."shifts" ADD CONSTRAINT "shifts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."shifts" ADD CONSTRAINT "shifts_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."shifts" ADD CONSTRAINT "shifts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."stops" ADD CONSTRAINT "stops_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "dispatch"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."stops" ADD CONSTRAINT "stops_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."stops" ADD CONSTRAINT "stops_delivery_task_id_delivery_tasks_id_fk" FOREIGN KEY ("delivery_task_id") REFERENCES "dispatch"."delivery_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assignments_one_live" ON "dispatch"."assignments" USING btree ("delivery_task_id") WHERE "dispatch"."assignments"."state" in ('soft', 'locked', 'active');--> statement-breakpoint
CREATE INDEX "assignments_run" ON "dispatch"."assignments" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_tasks_order" ON "dispatch"."delivery_tasks" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "delivery_tasks_branch_state" ON "dispatch"."delivery_tasks" USING btree ("branch_id","delivery_state");--> statement-breakpoint
CREATE INDEX "driver_locations_driver_time" ON "dispatch"."driver_locations" USING btree ("driver_id","recorded_at");--> statement-breakpoint
CREATE INDEX "driver_locations_time" ON "dispatch"."driver_locations" USING btree ("recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "drivers_staff" ON "dispatch"."drivers" USING btree ("staff_id");--> statement-breakpoint
CREATE INDEX "drivers_org" ON "dispatch"."drivers" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "runs_driver_state" ON "dispatch"."runs" USING btree ("driver_id","state");--> statement-breakpoint
CREATE INDEX "runs_org_time" ON "dispatch"."runs" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_one_open" ON "dispatch"."shifts" USING btree ("driver_id") WHERE "dispatch"."shifts"."state" <> 'ended';--> statement-breakpoint
CREATE INDEX "shifts_org_time" ON "dispatch"."shifts" USING btree ("organization_id","started_at");--> statement-breakpoint
CREATE INDEX "stops_run" ON "dispatch"."stops" USING btree ("run_id","sequence");