-- Omar, 2026-12-10: drop the single-points tables from PR 279. They are replaced by the gamified engine
-- (0002) before any program was switched on, so they hold no data anywhere.
DROP TABLE "loyalty"."entries" CASCADE;--> statement-breakpoint
DROP TABLE "loyalty"."programs" CASCADE;