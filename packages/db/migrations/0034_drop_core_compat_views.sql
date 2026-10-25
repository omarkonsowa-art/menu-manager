-- Crumb Core step 6 follow-up: every Worker reads the core schema directly (#144, #145), so the
-- public views kept under the moved tables' old names during that deploy are no longer used.
DROP VIEW "public"."organizations";--> statement-breakpoint
DROP VIEW "public"."brands";--> statement-breakpoint
DROP VIEW "public"."branches";--> statement-breakpoint
DROP VIEW "public"."users";--> statement-breakpoint
DROP VIEW "public"."roles";--> statement-breakpoint
DROP VIEW "public"."grants";--> statement-breakpoint
DROP VIEW "public"."sessions";--> statement-breakpoint
DROP VIEW "public"."audit_log";
