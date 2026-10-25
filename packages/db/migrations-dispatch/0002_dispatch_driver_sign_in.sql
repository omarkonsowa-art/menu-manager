CREATE TABLE "dispatch"."driver_logins" (
	"driver_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"phone" text NOT NULL,
	"pin_hash" text NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"pin_set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pin_set_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch"."driver_sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"driver_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dispatch"."driver_logins" ADD CONSTRAINT "driver_logins_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."driver_logins" ADD CONSTRAINT "driver_logins_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch"."driver_sessions" ADD CONSTRAINT "driver_sessions_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "dispatch"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "driver_logins_phone" ON "dispatch"."driver_logins" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "driver_sessions_driver" ON "dispatch"."driver_sessions" USING btree ("driver_id");