import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";
import * as allSchema from "../packages/db/src/all-schema";
import { migrationSets } from "../packages/db/src/migration-sets";
import type { Db } from "@menu/db";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/*
 * Loyalty migration 0008 moves an organization's existing loyalty data (kept per organization
 * before) into the program of its oldest brand, and gives every brand a program of its own.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let client: PGlite;
let db: Db;
let dir: string;
let orgId: string;
let oldBrand: string;
let newBrand: string;
let customerId: string;
const loyalty = migrationSets.find((m) => m.name === "loyalty")!;

beforeAll(async () => {
  // The loyalty migrations as they were before 0008.
  dir = mkdtempSync(join(tmpdir(), "loyalty-0007-"));
  cpSync(loyalty.migrationsFolder, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx < 8);
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify(journal));
  client = new PGlite();
  const d = drizzle(client, { schema: allSchema });
  for (const m of migrationSets) await migrate(d, { migrationsFolder: m.name === "loyalty" ? dir : m.migrationsFolder, migrationsTable: m.migrationsTable });
  db = d as unknown as Db;

  // Core data through the API (no loyalty route is called), then loyalty rows in the old shape.
  const mailer = new MemoryMailer();
  const api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, db, mailer);
  const seed = await seedSeekhMashwy(accounts.owner, xlsx);
  orgId = accounts.orgId;
  oldBrand = seed.brandId;
  newBrand = (await accounts.owner<{ id: string }>("POST", "/brands", { slug: "later-brand", nameEn: "Later Brand", nameAr: "علامة لاحقة" })).id;
  await db.execute(sql`update core.brands set created_at = now() + interval '1 day' where id = ${newBrand}`);
  customerId = "cus_migrationtest01";
  await db.execute(sql`insert into core.customers (id, organization_id, name, phone, phone_key) values (${customerId}, ${orgId}, 'Guest', '01000000009', '201000000009')`);
  await db.execute(sql`insert into loyalty.config_versions (organization_id, version, enabled, config, actor_kind, actor_id) values (${orgId}, 1, true, '{}'::jsonb, 'user', 'usr_owner')`);
  await db.execute(sql`insert into loyalty.members (customer_id, organization_id, xp_milli, accrual, streak, tokens) values (${customerId}, ${orgId}, 5000, '{}'::jsonb, '{}'::jsonb, 7)`);
  await db.execute(sql`insert into loyalty.xp_ledger (id, organization_id, customer_id, kind, xp_milli, actor_kind, actor_id) values ('lpe_migrationtest1', ${orgId}, ${customerId}, 'adjust', 5000, 'user', 'usr_owner')`);

  // Now 0008.
  await migrate(d, { migrationsFolder: loyalty.migrationsFolder, migrationsTable: loyalty.migrationsTable });
});
afterAll(async () => {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

const rows = async <T>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as { rows: T[] };

describe("loyalty migration 0008", () => {
  it("gives every brand its own program", async () => {
    const { rows: links } = await rows<{ brand_id: string; program_id: string; name: string }>(sql`select pb.brand_id, pb.program_id, p.name from loyalty.program_brands pb join loyalty.programs p on p.id = pb.program_id where p.organization_id = ${orgId}`);
    expect(links).toHaveLength(2);
    expect(new Set(links.map((l) => l.program_id)).size).toBe(2);
    expect(links.find((l) => l.brand_id === newBrand)!.name).toBe("Later Brand");
  });

  it("moves existing loyalty data to the oldest brand's program", async () => {
    const { rows: [first] } = await rows<{ program_id: string }>(sql`select program_id from loyalty.program_brands where brand_id = ${oldBrand}`);
    for (const table of ["config_versions", "members", "xp_ledger"]) {
      const { rows: moved } = await rows<{ program_id: string }>(sql.raw(`select program_id from loyalty.${table}`));
      expect(moved.map((r) => r.program_id)).toEqual([first!.program_id]);
    }
    const { rows: [m] } = await rows<{ tokens: number }>(sql`select tokens from loyalty.members where customer_id = ${customerId}`);
    expect(m!.tokens).toBe(7);
    const { rows: cols } = await rows<{ n: number }>(sql`select count(*)::int as n from information_schema.columns where table_schema = 'loyalty' and column_name = 'organization_id' and table_name <> 'programs'`);
    expect(cols[0]!.n).toBe(0);
  });
});
