-- Crumb Core step 6 (vault: platform/Crumb Core build plan). The tenant tree, people, access and audit
-- tables move from public into the core schema. Their rows, indexes, constraints, triggers and the
-- foreign keys pointing at them move with them; nothing is copied. Each old name stays as a simple
-- view (automatically updatable), so a Worker still running the previous code keeps reading and
-- writing until the new code is deployed. A later migration drops the views.
ALTER TABLE "public"."organizations" SET SCHEMA "core";--> statement-breakpoint
ALTER TABLE "public"."brands" SET SCHEMA "core";--> statement-breakpoint
ALTER TABLE "public"."branches" SET SCHEMA "core";--> statement-breakpoint
ALTER TABLE "public"."users" SET SCHEMA "core";--> statement-breakpoint
ALTER TABLE "public"."roles" SET SCHEMA "core";--> statement-breakpoint
ALTER TABLE "public"."grants" SET SCHEMA "core";--> statement-breakpoint
ALTER TABLE "public"."sessions" SET SCHEMA "core";--> statement-breakpoint
ALTER TABLE "public"."audit_log" SET SCHEMA "core";--> statement-breakpoint
CREATE VIEW "public"."organizations" AS SELECT * FROM "core"."organizations";--> statement-breakpoint
CREATE VIEW "public"."brands" AS SELECT * FROM "core"."brands";--> statement-breakpoint
CREATE VIEW "public"."branches" AS SELECT * FROM "core"."branches";--> statement-breakpoint
CREATE VIEW "public"."users" AS SELECT * FROM "core"."users";--> statement-breakpoint
CREATE VIEW "public"."roles" AS SELECT * FROM "core"."roles";--> statement-breakpoint
CREATE VIEW "public"."grants" AS SELECT * FROM "core"."grants";--> statement-breakpoint
CREATE VIEW "public"."sessions" AS SELECT * FROM "core"."sessions";--> statement-breakpoint
CREATE VIEW "public"."audit_log" AS SELECT * FROM "core"."audit_log";
