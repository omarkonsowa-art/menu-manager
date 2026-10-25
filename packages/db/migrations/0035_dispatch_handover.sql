-- Hands the Crumb Dispatch tables over to Dispatch's own migration sequence
-- (packages/db/migrations-dispatch). Nothing changes in the database: the tables made by 0029 and
-- 0031–0033 stay where they are. Only this sequence's schema snapshot stops listing them, so
-- `npm run db:generate` no longer sees Dispatch tables and Dispatch changes go through
-- `npm run db:generate:dispatch` from now on.
SELECT 1;
