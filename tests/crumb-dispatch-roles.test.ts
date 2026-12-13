import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { CAPABILITIES } from "../apps/api/src/auth/capabilities";
import { seedAccounts } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Team & Roles with Crumb Dispatch: the dispatch permissions, its starter roles and the Owner role. */
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;

type Role = { id: string; starterKey: string | null; capabilities: string[]; locked: boolean };
const DISPATCH = Object.keys(CAPABILITIES).filter((c) => c.startsWith("dispatch."));

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
});
afterAll(() => dbHandle.close());

const capabilityKeys = async () => (await accounts.owner<{ key: string }[]>("GET", "/team/capabilities")).map((c) => c.key);
const roles = () => accounts.owner<Role[]>("GET", "/team/roles");
const owner = async () => (await roles()).find((r) => r.starterKey === "owner")!;

describe("Dispatch in Team & Roles", () => {
  it("is hidden while Crumb Dispatch is off", async () => {
    expect((await capabilityKeys()).filter((c) => c.startsWith("dispatch."))).toEqual([]);
    expect((await roles()).some((r) => r.starterKey === "dispatcher")).toBe(false);
    expect((await owner()).capabilities.some((c) => c.startsWith("dispatch."))).toBe(false);
  });

  it("shows every dispatch permission, the Dispatcher roles and a full Owner role once switched on", async () => {
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    expect(await capabilityKeys()).toEqual(expect.arrayContaining(DISPATCH));
    const all = await roles();
    expect(all.find((r) => r.starterKey === "dispatcher")?.capabilities).toEqual(["dispatch.view", "dispatch.assign", "dispatch.batch", "orders.take", "orders.prepare", "customers.view"]);
    expect(all.some((r) => r.starterKey === "dispatch_supervisor")).toBe(true);
    expect((await owner()).capabilities).toEqual(expect.arrayContaining(DISPATCH));
  });

  it("gives existing Owner roles capabilities they are missing, and restores missing starter roles", async () => {
    const { roles: rolesTable } = schema;
    const ownerRole = await owner();
    await dbHandle.db.update(rolesTable).set({ capabilities: ownerRole.capabilities.filter((c) => !c.startsWith("dispatch.")) }).where(eq(rolesTable.id, ownerRole.id));
    await dbHandle.db.delete(rolesTable).where(and(eq(rolesTable.organizationId, accounts.orgId), eq(rolesTable.starterKey, "dispatcher")));
    expect((await owner()).capabilities).toEqual(expect.arrayContaining(DISPATCH));
    expect((await roles()).some((r) => r.starterKey === "dispatcher")).toBe(true);
  });

  it("tops up Dispatcher roles made before order taking with its rights, once, keeping what they had", async () => {
    const { roles: rolesTable } = schema;
    const dispatcher = (await roles()).find((r) => r.starterKey === "dispatcher")!;
    await dbHandle.db.update(rolesTable).set({ capabilities: ["dispatch.view", "dispatch.assign", "dispatch.batch", "dispatch.batch.break"] }).where(eq(rolesTable.id, dispatcher.id));
    const file = readFileSync(fileURLToPath(new URL("../packages/db/migrations/0040_dispatcher_order_rights.sql", import.meta.url)), "utf8");
    for (const statement of file.split("--> statement-breakpoint")) await dbHandle.db.execute(sql.raw(statement));
    for (const statement of file.split("--> statement-breakpoint")) await dbHandle.db.execute(sql.raw(statement)); // twice changes nothing more
    const after = (await roles()).find((r) => r.id === dispatcher.id)!;
    expect(after.capabilities).toEqual(["dispatch.view", "dispatch.assign", "dispatch.batch", "dispatch.batch.break", "orders.take", "customers.view"]);
  });

  it("takes the dispatch permissions off the Owner role when switched off", async () => {
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: false });
    expect((await owner()).capabilities.some((c) => c.startsWith("dispatch."))).toBe(false);
    expect((await capabilityKeys()).some((c) => c.startsWith("dispatch."))).toBe(false);
  });
});
