import { and, asc, eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { piecesFromPoints, revealOrder, stampProgress, stampRules, wholeXp } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { configFor } from "./loyalty";
import { notify } from "./loyalty-notify";

const { loyaltyMembers, loyaltyMemberStamps, loyaltyStamps } = schema;

/*
 * The stamp passport's database side (rules in @crumb/loyalty stamps.ts). Each program has a series
 * of stamp designs; a guest's nth stamp is the nth active design (the series repeats). Pieces are a
 * high-water mark on the member row, and every finished stamp is written to the guest's stamp book
 * once, so a refund never takes a piece or a stamp back. collectStamps runs wherever points can go
 * up (an order, a badge or challenge bonus, a staff correction), under the guest's loyalty lock.
 */

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

export type Stamp = typeof loyaltyStamps.$inferSelect;

export interface StampInput {
  name: { en: string; ar: string };
  art: string;
  revealOrder: number[] | null;
  status: "active" | "archived";
  sort: number;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
/** A design the apps draw (qaitbay, tram…); an unknown one shows as a plain stamp. */
const ART = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Reads a stamp design from a request body, or says what's wrong (400). */
export function stampInput(body: Record<string, unknown>): StampInput {
  const n = (body.name ?? {}) as Record<string, unknown>;
  const name = { en: text(n.en, 60), ar: text(n.ar, 60) };
  if (!name.en || !name.ar) throw fail(400, "Give the stamp a name in English and Arabic");
  const art = text(body.art, 40);
  if (!ART.test(art)) throw fail(400, "Pick the stamp's design");
  let order: number[] | null = null;
  if (body.revealOrder !== undefined && body.revealOrder !== null) {
    const r = body.revealOrder;
    if (!Array.isArray(r) || r.length > 24 || !r.every((i) => Number.isInteger(i) && i >= 0 && i < 24) || new Set(r).size !== r.length) throw fail(400, "List each piece once, in the order it appears");
    order = r as number[];
  }
  const status = body.status ?? "active";
  if (status !== "active" && status !== "archived") throw fail(400, "The status is active or archived");
  const sort = typeof body.sort === "number" && Number.isInteger(body.sort) ? Math.max(-10_000, Math.min(10_000, body.sort)) : 0;
  return { name, art, revealOrder: order, status, sort };
}

export async function listStamps(db: Db, programId: string): Promise<Stamp[]> {
  return db.select().from(loyaltyStamps).where(eq(loyaltyStamps.programId, programId)).orderBy(asc(loyaltyStamps.sort), asc(loyaltyStamps.createdAt), asc(loyaltyStamps.id));
}

export async function createStamp(db: Db, programId: string, input: StampInput): Promise<Stamp> {
  const [row] = await db.insert(loyaltyStamps).values({ id: newId("loyaltyStamp"), programId, ...input }).returning();
  return row!;
}

export async function updateStamp(db: Db, programId: string, id: string, input: StampInput): Promise<{ before: Stamp; after: Stamp }> {
  const [before] = await db.select().from(loyaltyStamps).where(and(eq(loyaltyStamps.id, id), eq(loyaltyStamps.programId, programId)));
  if (!before) throw fail(404, "Stamp not found");
  const [after] = await db.update(loyaltyStamps).set({ ...input, updatedAt: new Date() }).where(eq(loyaltyStamps.id, id)).returning();
  return { before, after: after! };
}

/**
 * The Alexandria series (Mabroom launch). Pieces are numbered left to right, top to bottom, in a
 * 2 x 3 grid; each order brings the sea and details in first and the landmark last.
 */
export const STARTER_STAMPS: Omit<StampInput, "status">[] = [
  { name: { en: "Qaitbay Citadel", ar: "قلعة قايتباي" }, art: "qaitbay", revealOrder: [4, 5, 1, 2, 3, 0], sort: 10 },
  { name: { en: "The Raml tram", ar: "ترام الرمل" }, art: "tram", revealOrder: [4, 0, 5, 1, 2, 3], sort: 20 },
  { name: { en: "Stanley Bridge", ar: "كوبري ستانلي" }, art: "bridge", revealOrder: [5, 4, 0, 1, 2, 3], sort: 30 },
  { name: { en: "Bibliotheca Alexandrina", ar: "مكتبة الإسكندرية" }, art: "library", revealOrder: [4, 5, 0, 1, 3, 2], sort: 40 },
];

/** Adds the starter series; skips designs the program already has. */
export async function addStarterStamps(db: Db, programId: string): Promise<Stamp[]> {
  const have = new Set((await listStamps(db, programId)).map((s) => s.art));
  const added: Stamp[] = [];
  for (const s of STARTER_STAMPS) if (!have.has(s.art)) added.push(await createStamp(db, programId, { ...s, status: "active" }));
  return added;
}

/** The design of a guest's nth stamp (1-based): the series in order, repeating; null with no designs. */
export const designFor = (series: Stamp[], number: number): Stamp | null => (series.length ? series[(number - 1) % series.length]! : null);

const activeSeries = async (db: Db, programId: string) => (await listStamps(db, programId)).filter((s) => s.status === "active");

/**
 * Tears off the pieces the guest's points now reach and files every stamp they finish into the
 * stamp book. Call it with the guest's member row locked. Returns the stamp numbers it finished.
 */
export async function collectStamps(db: Db, programId: string, customerId: string, opts: { orderId?: string | null; now?: Date } = {}): Promise<number[]> {
  const now = opts.now ?? new Date();
  const active = await configFor(db, programId, customerId);
  if (!active?.enabled) return [];
  const rules = stampRules(active.config);
  const [m] = await db.select().from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  if (!m) return [];
  const reach = piecesFromPoints(rules, wholeXp(m.xpMilli));
  if (reach <= m.stampPieces) return [];
  await db.update(loyaltyMembers).set({ stampPieces: reach, updatedAt: now }).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  const from = Math.floor(m.stampPieces / rules.piecesPerStamp) + 1;
  const to = Math.floor(reach / rules.piecesPerStamp);
  if (to < from) return [];
  const series = await activeSeries(db, programId);
  const done: number[] = [];
  for (let n = from; n <= to; n++) {
    const design = designFor(series, n);
    const added = await db
      .insert(loyaltyMemberStamps)
      .values({ programId, customerId, number: n, stampId: design?.id ?? null, orderId: opts.orderId ?? null, completedAt: now })
      .onConflictDoNothing()
      .returning({ number: loyaltyMemberStamps.number });
    if (added.length) done.push(n);
  }
  const last = done.length ? designFor(series, done[done.length - 1]!) : null;
  if (done.length) await notify(db, programId, customerId, "stamp", `stamp:${done[done.length - 1]}`, { n: done[done.length - 1], name: last?.name ?? { en: "", ar: "" }, link: "/rewards" }, now);
  return done;
}

export interface Passport {
  piecePoints: number;
  piecesPerStamp: number;
  /** The stamp being filled: its number, pieces so far and points toward the next piece. */
  stampNumber: number;
  pieces: number;
  pointsIntoPiece: number;
  pointsToNext: number;
  /** The current stamp's design, so the app can draw collected pieces. Its name stays a mystery until it's finished. */
  current: { art: string; revealOrder: number[] } | null;
  /** Finished stamps, newest first. */
  book: { number: number; name: { en: string; ar: string } | null; art: string | null; completedAt: Date }[];
}

/** The passport part of a guest's loyalty summary. */
export async function passportOf(db: Db, programId: string, customerId: string, config: Parameters<typeof stampRules>[0], member: { xpMilli: number; stampPieces: number } | null): Promise<Passport> {
  const rules = stampRules(config);
  const points = wholeXp(member?.xpMilli ?? 0);
  // Only collected pieces show, so the stamp and the book always agree.
  const p = stampProgress(rules, member?.stampPieces ?? 0, points);
  const [series, book] = await Promise.all([
    activeSeries(db, programId),
    db
      .select({ number: loyaltyMemberStamps.number, completedAt: loyaltyMemberStamps.completedAt, name: loyaltyStamps.name, art: loyaltyStamps.art })
      .from(loyaltyMemberStamps)
      .leftJoin(loyaltyStamps, eq(loyaltyStamps.id, loyaltyMemberStamps.stampId))
      .where(and(eq(loyaltyMemberStamps.programId, programId), eq(loyaltyMemberStamps.customerId, customerId)))
      .orderBy(asc(loyaltyMemberStamps.number)),
  ]);
  const design = designFor(series, p.stampNumber);
  return {
    piecePoints: p.piecePoints,
    piecesPerStamp: p.piecesPerStamp,
    stampNumber: p.stampNumber,
    pieces: p.pieces,
    pointsIntoPiece: p.pointsIntoPiece,
    pointsToNext: p.pointsToNext,
    current: design ? { art: design.art, revealOrder: revealOrder(design.revealOrder, rules.piecesPerStamp) } : null,
    book: book.reverse().map((b) => ({ number: b.number, name: b.name ?? null, art: b.art ?? null, completedAt: b.completedAt })),
  };
}
