import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { configProblems, DEFAULT_CONFIG, revealOrder, stampProgress, stampRules, type LoyaltyConfig } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { reconcileMember, saveConfig } from "../apps/api/src/loyalty";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { adjustMember } from "../apps/api/src/loyalty-rewards";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** The stamp passport: pieces from lifetime points, a stamp book, pieces never taken back. */

describe("stamp rules", () => {
  const rules = { piecePoints: 100, piecesPerStamp: 6 };
  it("counts pieces, the stamp being filled and points to the next piece", () => {
    expect(stampProgress(rules, 0, 0)).toEqual({ stampNumber: 1, completed: 0, pieces: 0, piecesPerStamp: 6, piecePoints: 100, pointsIntoPiece: 0, pointsToNext: 100 });
    expect(stampProgress(rules, 3, 370)).toMatchObject({ stampNumber: 1, pieces: 3, pointsIntoPiece: 70, pointsToNext: 30 });
    expect(stampProgress(rules, 6, 600)).toMatchObject({ stampNumber: 2, completed: 1, pieces: 0, pointsToNext: 100 });
    // After a refund the pieces stay and the next one waits for points to catch up.
    expect(stampProgress(rules, 8, 250)).toMatchObject({ stampNumber: 2, pieces: 2, pointsIntoPiece: 0, pointsToNext: 650 });
  });

  it("uses a stamp's own reveal order only when it lists every piece once", () => {
    expect(revealOrder([4, 5, 1, 2, 3, 0], 6)).toEqual([4, 5, 1, 2, 3, 0]);
    expect(revealOrder([4, 5, 1], 6)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(revealOrder([0, 0, 1, 2, 3, 4], 6)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(revealOrder(null, 4)).toEqual([0, 1, 2, 3]);
  });

  it("defaults settings saved before stamps and checks new ones", () => {
    const { stamps: _drop, ...old } = DEFAULT_CONFIG;
    expect(stampRules(old as LoyaltyConfig)).toEqual({ piecePoints: 100, piecesPerStamp: 6 });
    expect(configProblems(old as LoyaltyConfig)).toEqual([]);
    expect(configProblems({ ...DEFAULT_CONFIG, stamps: { piecePoints: 0, piecesPerStamp: 6 } })).toContain("Each stamp piece needs 1 or more points");
    expect(configProblems({ ...DEFAULT_CONFIG, stamps: { piecePoints: 100, piecesPerStamp: 1 } })).toContain("A stamp has 2 to 24 pieces");
  });
});

const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
const base = "/public/brands/seekh-mashwy";
const owner = { kind: "user" as const, id: "usr_owner" };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
  await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, owner);
});
afterAll(() => dbHandle.close());

let ref = 0;
const order = (phone: string, egp: number, at: string): OrderInput => ({
  source: "foodics",
  externalRef: `ST-${++ref}`,
  branchId: seed.branchA.id,
  channel: "pickup",
  state: "completed",
  placedAt: at,
  subtotal: egp * 100,
  discount: 0,
  deliveryFee: 0,
  total: egp * 100,
  paymentType: "card",
  customer: { name: "Guest", phone },
  items: [{ name: "Wrap", quantity: 1, unitPrice: egp * 100 }],
});
const ingest = (o: OrderInput) => ingestOrder(db, accounts.orgId, o, { kind: "integration", id: "foodics" });
const signIn = async (phone: string): Promise<{ me: ApiCall; customerId: string }> => {
  const guest = client(api);
  const start = await guest<{ testCode: string }>("POST", `${base}/sign-in`, { phone });
  const v = await guest<{ token: string; customer: { id: string } }>("POST", `${base}/sign-in/verify`, { phone, code: start.testCode });
  return { me: client(api, v.token), customerId: v.customer.id };
};

type Stamp = { id: string; name: { en: string; ar: string }; art: string; revealOrder: number[] | null; status: string; sort: number };
type Passport = {
  piecePoints: number;
  piecesPerStamp: number;
  stampNumber: number;
  pieces: number;
  pointsIntoPiece: number;
  pointsToNext: number;
  current: { art: string; revealOrder: number[] } | null;
  book: { number: number; name: { en: string; ar: string } | null; art: string | null; completedAt: string }[];
};
const passport = async (me: ApiCall) => (await me<{ passport: Passport }>("GET", `${base}/me/loyalty`)).passport;

describe("stamp series", () => {
  it("adds the Alexandria four once and checks input", async () => {
    const first = await accounts.owner<{ added: number; stamps: Stamp[] }>("POST", "/loyalty/stamps/starter");
    expect(first.added).toBe(4);
    expect(first.stamps.map((s) => s.art)).toEqual(["qaitbay", "tram", "bridge", "library"]);
    expect((await accounts.owner<{ added: number }>("POST", "/loyalty/stamps/starter")).added).toBe(0);
    const make = (over: Record<string, unknown>) => accounts.owner<Stamp>("POST", "/loyalty/stamps", { name: { en: "Corniche", ar: "الكورنيش" }, art: "corniche", ...over });
    expect(await status(make({ name: { en: "Corniche", ar: "" } }))).toBe(400);
    expect(await status(make({ art: "Not OK!" }))).toBe(400);
    expect(await status(make({ revealOrder: [0, 0, 1] }))).toBe(400);
    const extra = await make({ status: "archived", sort: 50 });
    expect(extra.status).toBe("archived");
    const moved = await accounts.owner<Stamp>("PUT", `/loyalty/stamps/${extra.id}`, { name: extra.name, art: "corniche", status: "archived", sort: 60 });
    expect(moved.sort).toBe(60);
  });
});

describe("a guest's passport", () => {
  const phone = "+201000000771";
  let g: { me: ApiCall; customerId: string };
  let second: OrderInput;

  it("starts blank on the first design", async () => {
    g = await signIn(phone);
    const p = await passport(g.me);
    expect(p).toMatchObject({ piecePoints: 100, piecesPerStamp: 6, stampNumber: 1, pieces: 0, pointsToNext: 100, book: [] });
    // The current stamp's name stays a mystery; only its design and reveal order are sent.
    expect(p.current).toEqual({ art: "qaitbay", revealOrder: [4, 5, 1, 2, 3, 0] });
  });

  it("tears off a piece for every 100 points", async () => {
    await ingest(order(phone, 250, "2026-12-01T12:00:00Z"));
    expect(await passport(g.me)).toMatchObject({ stampNumber: 1, pieces: 2, pointsIntoPiece: 50, pointsToNext: 50 });
  });

  it("finishes a stamp into the book and starts the next design", async () => {
    // Day 2 of the streak: 450 x 1.25 = 562 points, 812 in all = 8 pieces.
    second = order(phone, 450, "2026-12-02T12:00:00Z");
    await ingest(second);
    const p = await passport(g.me);
    expect(p).toMatchObject({ stampNumber: 2, pieces: 2, pointsIntoPiece: 12 });
    expect(p.current?.art).toBe("tram");
    expect(p.book).toHaveLength(1);
    expect(p.book[0]).toMatchObject({ number: 1, name: { en: "Qaitbay Citadel", ar: "قلعة قايتباي" }, art: "qaitbay" });
    const notes = await db.select().from(schema.loyaltyNotifications).where(and(eq(schema.loyaltyNotifications.customerId, g.customerId), eq(schema.loyaltyNotifications.kind, "stamp")));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title.en).toBe("Stamp complete: Qaitbay Citadel");
  });

  it("never takes a piece or a stamp back after a cancellation", async () => {
    await ingest({ ...second, state: "cancelled" });
    const p = await passport(g.me);
    expect(p).toMatchObject({ stampNumber: 2, pieces: 2, pointsIntoPiece: 0, pointsToNext: 650 });
    expect(p.book).toHaveLength(1);
    expect((await reconcileMember(db, programId, g.customerId)).ok).toBe(true);
  });

  it("counts staff-added points toward pieces", async () => {
    await db.transaction((t) => adjustMember(t as unknown as Db, programId, g.customerId, { tokens: 0, xp: 1_000, reason: "goodwill", note: "Late order" }, owner));
    // 250 + 1000 = 1250 points = 12 pieces: the second stamp is done too.
    const p = await passport(g.me);
    expect(p).toMatchObject({ stampNumber: 3, pieces: 0, pointsIntoPiece: 50 });
    expect(p.book.map((b) => b.art)).toEqual(["tram", "qaitbay"]);
    expect(p.current?.art).toBe("bridge");
  });

  it("shows the same passport to staff", async () => {
    const staff = await accounts.owner<{ passport: Passport }>("GET", `/customers/${g.customerId}/loyalty`);
    expect(staff.passport.stampNumber).toBe(3);
  });
});
