ALTER TABLE "organizations" ADD COLUMN "deletion_scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "deletion_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "deletion_requested_by" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "deletion_reason" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "purged_scope" jsonb;--> statement-breakpoint
-- The audit log stays append-only, with one narrow exception: the organization purge may DELETE
-- (never UPDATE) the rows of the one organization it is purging. It names that organization with a
-- transaction-local setting (set_config('menu.audit_purge_org', <id>, true)), which ends with the
-- transaction. Without it, or for any other organization's rows, or for TRUNCATE, it still refuses.
CREATE OR REPLACE FUNCTION "audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  purge_org text := nullif(current_setting('menu.audit_purge_org', true), '');
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW' AND purge_org IS NOT NULL THEN
    IF OLD."organization_id" = purge_org THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;
