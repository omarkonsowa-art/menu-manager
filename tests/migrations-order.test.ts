import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { migrationSets } from "../packages/db/src/migration-sets";
import * as coreSchema from "../packages/db/src/schema";
import * as dispatchSchema from "../packages/db/src/dispatch-schema";
import * as loyaltySchema from "../packages/db/src/loyalty-schema";
import { createLocalDb } from "../packages/db/src/local";

/*
 * Guards the migration sequences. Each project (Menu/Core, Dispatch...) has its own folder and
 * bookkeeping table (packages/db/src/migration-sets.ts), so projects never renumber each other's
 * migrations. Inside one folder, drizzle's migrator applies a migration only when its `when` is later
 * than the last one applied, so a migration that lands with an older `when` than one already
 * deployed is skipped silently. Rule (docs/deploy/database.md): when two branches of the same
 * project both add a migration, whoever merges second rebases and regenerates theirs.
 */
for (const set of migrationSets) {
  const dir = `${set.migrationsFolder}/`;
  const journal = JSON.parse(readFileSync(`${dir}meta/_journal.json`, "utf8")) as { entries: { idx: number; tag: string; when: number }[] };
  const snapshot = (n: string) => JSON.parse(readFileSync(`${dir}meta/${n}_snapshot.json`, "utf8")) as { id: string; prevId: string };

  describe(`${set.name} migration sequence`, () => {
    it("numbers migrations 0, 1, 2… with one SQL file each and nothing else", () => {
      journal.entries.forEach((e, i) => {
        expect(e.idx, e.tag).toBe(i);
        expect(e.tag.slice(0, 4), e.tag).toBe(String(i).padStart(4, "0"));
      });
      const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
      expect(files).toEqual(journal.entries.map((e) => `${e.tag}.sql`));
    });

    it("gives each migration a later time than the one before, or the database would skip it", () => {
      for (let i = 1; i < journal.entries.length; i++) {
        const [prev, cur] = [journal.entries[i - 1]!, journal.entries[i]!];
        expect(cur.when, `${cur.tag} must be newer than ${prev.tag}: rebase on main and regenerate it`).toBeGreaterThan(prev.when);
      }
    });

    it("chains every schema snapshot to the one before", () => {
      let prev: string | null = null;
      for (const e of journal.entries) {
        const s = snapshot(e.tag.slice(0, 4));
        if (prev) expect(s.prevId, `${e.tag} snapshot was made on an older main: rebase and regenerate`).toBe(prev);
        prev = s.id;
      }
    });
  });
}

const tableSchemas = (mod: Record<string, unknown>) =>
  Object.entries(mod).flatMap(([name, v]) => (v instanceof PgTable ? [[name, getTableConfig(v).schema ?? "public"] as const] : []));

describe("module schema files", () => {
  it("keeps Dispatch tables in dispatch-schema.ts and only there, so each sequence generates its own", () => {
    for (const [name, schema] of tableSchemas(coreSchema)) expect(schema, `${name} belongs in dispatch-schema.ts`).not.toBe("dispatch");
    for (const [name, schema] of tableSchemas(dispatchSchema)) expect(schema, `${name} belongs in schema.ts`).toBe("dispatch");
  });

  it("keeps Loyalty tables in loyalty-schema.ts and only there", () => {
    for (const [name, schema] of [...tableSchemas(coreSchema), ...tableSchemas(dispatchSchema)]) expect(schema, `${name} belongs in loyalty-schema.ts`).not.toBe("loyalty");
    for (const [name, schema] of tableSchemas(loyaltySchema)) expect(schema, `${name} doesn't belong in loyalty-schema.ts`).toBe("loyalty");
  });

  it("records each sequence in its own table when a database is set up", async () => {
    const { db, close } = await createLocalDb();
    try {
      for (const set of migrationSets) {
        const journal = JSON.parse(readFileSync(`${set.migrationsFolder}/meta/_journal.json`, "utf8")) as { entries: unknown[] };
        const rows = await db.execute(sql.raw(`select count(*)::int as n from drizzle."${set.migrationsTable}"`));
        expect((rows as unknown as { rows: { n: number }[] }).rows[0]!.n, set.name).toBe(journal.entries.length);
      }
    } finally {
      await close();
    }
  });
});
