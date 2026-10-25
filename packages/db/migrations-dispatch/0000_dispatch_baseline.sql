-- Starting point of Crumb Dispatch's own migration sequence. Nothing changes in the database: the
-- Dispatch tables already exist, made by 0029 and 0031–0033 in packages/db/migrations (which always
-- runs first). This migration's snapshot records them so that `npm run db:generate:dispatch` writes
-- only what changes from here on.
SELECT 1;
