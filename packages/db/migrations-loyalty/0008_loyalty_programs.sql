-- Loyalty programs (Dec 2026): every brand earns in its own program; brands can share one later.
-- Every existing brand gets its own program; existing loyalty data moves to the program of its
-- organization's oldest brand.
CREATE TABLE "loyalty"."program_brands" (
	"brand_id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL
);--> statement-breakpoint
CREATE TABLE "loyalty"."programs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "loyalty"."program_brands" ADD CONSTRAINT "program_brands_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "core"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."program_brands" ADD CONSTRAINT "program_brands_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."programs" ADD CONSTRAINT "programs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "core"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "program_brands_program" ON "loyalty"."program_brands" USING btree ("program_id");--> statement-breakpoint
CREATE INDEX "programs_org" ON "loyalty"."programs" USING btree ("organization_id");--> statement-breakpoint
INSERT INTO "loyalty"."programs" ("id", "organization_id", "name")
SELECT 'lpg_' || substr(md5(b."id"), 1, 16), b."organization_id", b."name_en"
FROM "core"."brands" b;--> statement-breakpoint
INSERT INTO "loyalty"."program_brands" ("brand_id", "program_id")
SELECT b."id", 'lpg_' || substr(md5(b."id"), 1, 16)
FROM "core"."brands" b;--> statement-breakpoint
CREATE TEMP TABLE "loyalty_first_program" AS
SELECT DISTINCT ON (b."organization_id") b."organization_id", 'lpg_' || substr(md5(b."id"), 1, 16) AS "program_id"
FROM "core"."brands" b
ORDER BY b."organization_id", b."created_at", b."id";--> statement-breakpoint
ALTER TABLE "loyalty"."achievements" DROP CONSTRAINT "achievements_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."challenges" DROP CONSTRAINT "challenges_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."config_versions" DROP CONSTRAINT "config_versions_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."experiments" DROP CONSTRAINT "experiments_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."member_achievements" DROP CONSTRAINT "member_achievements_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" DROP CONSTRAINT "member_challenges_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."members" DROP CONSTRAINT "members_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."notice_prefs" DROP CONSTRAINT "notice_prefs_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."notifications" DROP CONSTRAINT "notifications_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."orders" DROP CONSTRAINT "orders_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" DROP CONSTRAINT "redemptions_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."rewards" DROP CONSTRAINT "rewards_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."token_ledger" DROP CONSTRAINT "token_ledger_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."token_lots" DROP CONSTRAINT "token_lots_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "loyalty"."xp_ledger" DROP CONSTRAINT "xp_ledger_organization_id_organizations_id_fk";--> statement-breakpoint
DROP INDEX "loyalty"."achievements_org";--> statement-breakpoint
DROP INDEX "loyalty"."challenges_org";--> statement-breakpoint
DROP INDEX "loyalty"."experiments_org";--> statement-breakpoint
DROP INDEX "loyalty"."members_org";--> statement-breakpoint
DROP INDEX "loyalty"."redemptions_org_code";--> statement-breakpoint
DROP INDEX "loyalty"."rewards_org";--> statement-breakpoint
DROP INDEX "loyalty"."member_achievements_customer";--> statement-breakpoint
DROP INDEX "loyalty"."member_challenges_customer";--> statement-breakpoint
DROP INDEX "loyalty"."notifications_once";--> statement-breakpoint
DROP INDEX "loyalty"."notifications_customer";--> statement-breakpoint
DROP INDEX "loyalty"."orders_customer_time";--> statement-breakpoint
DROP INDEX "loyalty"."redemptions_idempotency";--> statement-breakpoint
DROP INDEX "loyalty"."redemptions_customer_state";--> statement-breakpoint
DROP INDEX "loyalty"."token_ledger_customer_time";--> statement-breakpoint
DROP INDEX "loyalty"."token_lots_customer_expiry";--> statement-breakpoint
DROP INDEX "loyalty"."xp_ledger_customer_time";--> statement-breakpoint
ALTER TABLE "loyalty"."config_versions" DROP CONSTRAINT "config_versions_organization_id_version_pk";--> statement-breakpoint
ALTER TABLE "loyalty"."members" DROP CONSTRAINT "members_pkey";--> statement-breakpoint
ALTER TABLE "loyalty"."notice_prefs" DROP CONSTRAINT "notice_prefs_pkey";--> statement-breakpoint
ALTER TABLE "loyalty"."achievements" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."achievements" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."achievements" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."achievements" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."challenges" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."challenges" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."challenges" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."challenges" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."config_versions" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."config_versions" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."config_versions" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."config_versions" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."experiments" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."experiments" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."experiments" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."experiments" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."member_achievements" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."member_achievements" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."member_achievements" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."member_achievements" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."member_challenges" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."member_challenges" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."members" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."members" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."members" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."members" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."notice_prefs" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."notice_prefs" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."notice_prefs" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."notice_prefs" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."notifications" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."notifications" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."notifications" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."notifications" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."orders" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."orders" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."orders" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."orders" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."redemptions" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."redemptions" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."rewards" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."rewards" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."rewards" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."rewards" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."token_ledger" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."token_ledger" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."token_ledger" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."token_ledger" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."token_lots" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."token_lots" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."token_lots" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."token_lots" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."xp_ledger" ADD COLUMN "program_id" text;--> statement-breakpoint
UPDATE "loyalty"."xp_ledger" x SET "program_id" = f."program_id" FROM "loyalty_first_program" f WHERE f."organization_id" = x."organization_id";--> statement-breakpoint
DELETE FROM "loyalty"."xp_ledger" WHERE "program_id" IS NULL;--> statement-breakpoint
ALTER TABLE "loyalty"."xp_ledger" ALTER COLUMN "program_id" SET NOT NULL;--> statement-breakpoint
DROP TABLE "loyalty_first_program";--> statement-breakpoint
ALTER TABLE "loyalty"."config_versions" ADD CONSTRAINT "config_versions_program_id_version_pk" PRIMARY KEY("program_id","version");--> statement-breakpoint
ALTER TABLE "loyalty"."members" ADD CONSTRAINT "members_program_id_customer_id_pk" PRIMARY KEY("program_id","customer_id");--> statement-breakpoint
ALTER TABLE "loyalty"."notice_prefs" ADD CONSTRAINT "notice_prefs_program_id_customer_id_pk" PRIMARY KEY("program_id","customer_id");--> statement-breakpoint
ALTER TABLE "loyalty"."achievements" ADD CONSTRAINT "achievements_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."challenges" ADD CONSTRAINT "challenges_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."config_versions" ADD CONSTRAINT "config_versions_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."experiments" ADD CONSTRAINT "experiments_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."member_achievements" ADD CONSTRAINT "member_achievements_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" ADD CONSTRAINT "member_challenges_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."members" ADD CONSTRAINT "members_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."notice_prefs" ADD CONSTRAINT "notice_prefs_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."notifications" ADD CONSTRAINT "notifications_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."orders" ADD CONSTRAINT "orders_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" ADD CONSTRAINT "redemptions_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."rewards" ADD CONSTRAINT "rewards_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."token_ledger" ADD CONSTRAINT "token_ledger_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."token_lots" ADD CONSTRAINT "token_lots_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty"."xp_ledger" ADD CONSTRAINT "xp_ledger_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "loyalty"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "achievements_program" ON "loyalty"."achievements" USING btree ("program_id","status");--> statement-breakpoint
CREATE INDEX "challenges_program" ON "loyalty"."challenges" USING btree ("program_id","status");--> statement-breakpoint
CREATE INDEX "experiments_program" ON "loyalty"."experiments" USING btree ("program_id","status");--> statement-breakpoint
CREATE INDEX "redemptions_program_code" ON "loyalty"."redemptions" USING btree ("program_id","code");--> statement-breakpoint
CREATE INDEX "rewards_program" ON "loyalty"."rewards" USING btree ("program_id","status");--> statement-breakpoint
CREATE INDEX "member_achievements_customer" ON "loyalty"."member_achievements" USING btree ("program_id","customer_id","unlocked_at");--> statement-breakpoint
CREATE INDEX "member_challenges_customer" ON "loyalty"."member_challenges" USING btree ("program_id","customer_id","completed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_once" ON "loyalty"."notifications" USING btree ("program_id","customer_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "notifications_customer" ON "loyalty"."notifications" USING btree ("program_id","customer_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_customer_time" ON "loyalty"."orders" USING btree ("program_id","customer_id","placed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "redemptions_idempotency" ON "loyalty"."redemptions" USING btree ("program_id","customer_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "redemptions_customer_state" ON "loyalty"."redemptions" USING btree ("program_id","customer_id","state");--> statement-breakpoint
CREATE INDEX "token_ledger_customer_time" ON "loyalty"."token_ledger" USING btree ("program_id","customer_id","created_at");--> statement-breakpoint
CREATE INDEX "token_lots_customer_expiry" ON "loyalty"."token_lots" USING btree ("program_id","customer_id","expires_at");--> statement-breakpoint
CREATE INDEX "xp_ledger_customer_time" ON "loyalty"."xp_ledger" USING btree ("program_id","customer_id","created_at");--> statement-breakpoint
ALTER TABLE "loyalty"."achievements" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."challenges" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."config_versions" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."experiments" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."member_achievements" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."member_challenges" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."members" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."notice_prefs" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."notifications" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."orders" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."redemptions" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."rewards" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."token_ledger" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."token_lots" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "loyalty"."xp_ledger" DROP COLUMN "organization_id";
