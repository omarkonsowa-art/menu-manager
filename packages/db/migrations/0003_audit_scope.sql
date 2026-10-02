ALTER TABLE "audit_log" ADD COLUMN "brand_id" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "branch_id" text;--> statement-breakpoint
CREATE INDEX "audit_log_org_time" ON "audit_log" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_log_branch_time" ON "audit_log" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_log_brand_time" ON "audit_log" USING btree ("brand_id","created_at");--> statement-breakpoint
-- Fill brand and branch on earlier entries from what they point at.
UPDATE "audit_log" a SET "branch_id" = b."id", "brand_id" = b."brand_id" FROM "branches" b WHERE a."entity" = 'branch' AND a."entity_id" = b."id";--> statement-breakpoint
UPDATE "audit_log" a SET "branch_id" = b."id", "brand_id" = b."brand_id" FROM "branches" b WHERE a."entity" IN ('branch_product', 'branch_option_price') AND split_part(a."entity_id", '/', 1) = b."id";--> statement-breakpoint
UPDATE "audit_log" a SET "brand_id" = p."brand_id" FROM "products" p WHERE a."entity" = 'product' AND a."entity_id" = p."id";--> statement-breakpoint
UPDATE "audit_log" SET "brand_id" = "entity_id" WHERE "entity" = 'brand';--> statement-breakpoint
UPDATE "audit_log" a SET "organization_id" = br."organization_id" FROM "brands" br WHERE a."organization_id" IS NULL AND a."brand_id" = br."id";--> statement-breakpoint
-- The audit log is append-only: nobody, the API included, can change or remove an entry.
CREATE FUNCTION "audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "audit_log_no_update_delete" BEFORE UPDATE OR DELETE ON "audit_log" FOR EACH ROW EXECUTE FUNCTION "audit_log_append_only"();
--> statement-breakpoint
CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "audit_log_append_only"();
