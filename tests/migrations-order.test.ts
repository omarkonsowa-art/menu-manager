import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/*
 * Guards the migration sequence that several Crumb projects (Menu, Core, Dispatch...) add to at
 * once. Drizzle's migrator applies a migration only when its `when` is later than the last one
 * applied to the database, so a migration that lands with an older `when` than one already
 * deployed is skipped silently. Rule (docs/deploy/database.md): rebase on main and regenerate your
 * migration before merging, so it takes the next number and a fresh time.
 */
const dir = fileURLToPath(new URL("../packages/db/migrations/", import.meta.url));
const journal = JSON.parse(readFileSync(`${dir}meta/_journal.json`, "utf8")) as { entries: { idx: number; tag: string; when: number }[] };
const snapshot = (n: string) => JSON.parse(readFileSync(`${dir}meta/${n}_snapshot.json`, "utf8")) as { id: string; prevId: string };

describe("migration sequence", () => {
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
