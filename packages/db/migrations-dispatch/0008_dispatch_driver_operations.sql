CREATE TABLE "dispatch"."driver_operations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dispatch"."driver_operations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"driver_id" text NOT NULL,
	"op_id" text NOT NULL,
	"delivery_task_id" text,
	"action" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" integer NOT NULL,
	"response" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dispatch"."driver_operations" ADD CONSTRAINT "driver_operations_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."driver_operations" ADD CONSTRAINT "driver_operations_delivery_task_id_delivery_tasks_id_fk" FOREIGN KEY ("delivery_task_id") REFERENCES "dispatch"."delivery_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "driver_operations_op" ON "dispatch"."driver_operations" USING btree ("driver_id","op_id");--> statement-breakpoint
CREATE INDEX "driver_operations_time" ON "dispatch"."driver_operations" USING btree ("received_at");