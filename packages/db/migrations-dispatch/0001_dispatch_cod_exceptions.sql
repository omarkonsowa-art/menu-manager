CREATE TABLE "dispatch"."cod_entries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dispatch"."cod_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"driver_id" text NOT NULL,
	"shift_id" text NOT NULL,
	"delivery_task_id" text,
	"kind" text NOT NULL,
	"amount" integer NOT NULL,
	"reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."cod_reconciliations" (
	"shift_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"driver_id" text NOT NULL,
	"collected" integer NOT NULL,
	"returned" integer NOT NULL,
	"deposited" integer NOT NULL,
	"expected" integer NOT NULL,
	"submitted" integer NOT NULL,
	"difference" integer NOT NULL,
	"state" text NOT NULL,
	"notes" text,
	"recorded_by" text NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."exceptions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dispatch"."exceptions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"category" text NOT NULL,
	"severity" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"delivery_task_id" text,
	"run_id" text,
	"driver_id" text,
	"details" text,
	"recommended_action" text NOT NULL,
	"resolution" text,
	"resolution_note" text,
	"opened_by" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_by" text,
	"acknowledged_at" timestamp with time zone,
	"resolved_by" text,
	"resolved_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dispatch"."cod_entries" ADD CONSTRAINT "cod_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."cod_entries" ADD CONSTRAINT "cod_entries_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."cod_entries" ADD CONSTRAINT "cod_entries_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "dispatch"."shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."cod_entries" ADD CONSTRAINT "cod_entries_delivery_task_id_delivery_tasks_id_fk" FOREIGN KEY ("delivery_task_id") REFERENCES "dispatch"."delivery_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."cod_reconciliations" ADD CONSTRAINT "cod_reconciliations_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "dispatch"."shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."cod_reconciliations" ADD CONSTRAINT "cod_reconciliations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."cod_reconciliations" ADD CONSTRAINT "cod_reconciliations_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."exceptions" ADD CONSTRAINT "exceptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."exceptions" ADD CONSTRAINT "exceptions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "core"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."exceptions" ADD CONSTRAINT "exceptions_delivery_task_id_delivery_tasks_id_fk" FOREIGN KEY ("delivery_task_id") REFERENCES "dispatch"."delivery_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."exceptions" ADD CONSTRAINT "exceptions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "dispatch"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."exceptions" ADD CONSTRAINT "exceptions_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cod_entries_shift" ON "dispatch"."cod_entries" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "cod_entries_driver" ON "dispatch"."cod_entries" USING btree ("driver_id","created_at");--> statement-breakpoint
CREATE INDEX "exceptions_branch_state" ON "dispatch"."exceptions" USING btree ("branch_id","state","opened_at");--> statement-breakpoint
CREATE INDEX "exceptions_task" ON "dispatch"."exceptions" USING btree ("delivery_task_id");