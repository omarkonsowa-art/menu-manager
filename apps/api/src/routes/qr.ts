import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { keys } from "@menu/core";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { getBranchWithBrand } from "../catalog";
import { newQrToken } from "../ids";
import { syncPicker } from "../picker";
import { qrPdf, qrPng, qrSvg, type QrCard } from "../qr";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { qrCodes } = schema;

const bad = (message: string) => new HTTPException(400, { message });
const tableName = (v: unknown, i = "") => {
  if (v === null) return null;
  if (typeof v !== "string" || !v.trim() || v.trim().length > 20) throw bad(`table${i} must be a short name or number, up to 20 characters`);
  return v.trim();
};
/** Postgres unique violation (also when wrapped by the driver). */
const isUniqueViolation = (e: unknown): boolean => {
  const err = e as { code?: string; cause?: unknown } | null;
  return !!err && (err.code === "23505" || (err.cause !== undefined && isUniqueViolation(err.cause)));
};
const labelOf = (v: unknown) => {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || v.length > 80) throw bad("label must be text, up to 80 characters");
  return v.trim();
};

/**
 * Printable QR codes (PRD section 7). A code holds only a random token, and the token points at a
 * branch, never at a menu version, so a printed code keeps working through menu, price, name and
 * address changes. Codes can be for the whole branch or for one table, switched off if a card is
 * lost (and back on), and exported as SVG, PNG or a PDF sheet of cut-out table cards.
 */
export function registerQrRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store, guestBaseUrl } = deps;
  const urlOf = (token: string) => `${guestBaseUrl}/m/${token}`;
  const view = (q: typeof qrCodes.$inferSelect) => ({ ...q, url: urlOf(q.token) });

  /** Codes take effect at once; they don't wait for a publish. Whole-branch codes also feed the brand's branch picker. */
  const sync = async (q: { token: string; branchId: string; active: boolean; table: string | null }, brandId: string, before?: { table: string | null }) => {
    if (q.active) await store.kv.put(keys.qr(q.token), q.branchId);
    else await store.kv.delete(keys.qr(q.token));
    if (q.active && q.table) await store.kv.put(keys.qrTable(q.token), q.table);
    else await store.kv.delete(keys.qrTable(q.token));
    if (q.table === null || before?.table === null) await syncPicker(db, store, brandId);
  };

  const codeTarget = async (c: { req: { param(k: string): string | undefined } }, p: Parameters<typeof branchTarget>[1]) => {
    const [q] = await db.select().from(qrCodes).where(eq(qrCodes.token, c.req.param("token")!));
    if (!q) throw new HTTPException(404, { message: "QR code not found" });
    return { q, t: await branchTarget(db, p, q.branchId) };
  };

  app.get("/branches/:branchId/qr", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const rows = await db.select().from(qrCodes).where(eq(qrCodes.branchId, t.branchId)).orderBy(asc(qrCodes.createdAt), asc(qrCodes.token));
    return c.json(rows.map(view));
  });

  /**
   * New codes: { label?, table? } for one, or { tables: ["1", "2", ...] } for one per table. A table
   * that already has an active code keeps it (reprinting the sheet never invalidates cards).
   */
  app.post("/branches/:branchId/qr", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "qr.manage", t);
    const b = await c.req.json<{ label?: string; table?: string | null; tables?: string[] }>();
    const label = labelOf(b.label);
    let wanted: (string | null)[];
    if (b.tables !== undefined) {
      if (!Array.isArray(b.tables) || !b.tables.length || b.tables.length > 300) throw bad("tables must be a list of 1 to 300 table names");
      wanted = [...new Set(b.tables.map((x, i) => tableName(x === null ? undefined : x, `s[${i}]`)))];
    } else wanted = [b.table === undefined ? null : tableName(b.table)];
    const existing = await db.select().from(qrCodes).where(and(eq(qrCodes.branchId, t.branchId), eq(qrCodes.active, true)));
    const created = [];
    const kept = [];
    for (const table of wanted) {
      const have = table !== null ? existing.find((q) => q.table === table) : undefined;
      if (have) {
        kept.push(view(have));
        continue;
      }
      const row = { token: newQrToken(), branchId: t.branchId, label: label ?? (table ? `Table ${table}` : "Branch"), table, active: true };
      // Two people adding the same table at once: the unique index lets one in, the other keeps it.
      const [inserted] = await db.insert(qrCodes).values(row).onConflictDoNothing().returning();
      if (!inserted) {
        const [other] = await db.select().from(qrCodes).where(and(eq(qrCodes.branchId, t.branchId), eq(qrCodes.table, table!), eq(qrCodes.active, true)));
        if (other) kept.push(view(other));
        continue;
      }
      await sync(row, t.brandId);
      await audit(db, { ...actorOf(p), action: "create", entity: "qr_code", entityId: row.token, brandId: t.brandId, branchId: t.branchId, after: row });
      created.push(view({ ...row, createdAt: new Date() }));
    }
    return c.json({ created, kept }, created.length ? 201 : 200);
  });

  /** Rename, change table, or switch a code off (a lost card) and on: { label?, table?, active? }. */
  app.patch("/qr/:token", async (c) => {
    const p = merchant(c);
    const { q, t } = await codeTarget(c, p);
    demand(p, "qr.manage", t);
    const b = await c.req.json<{ label?: string; table?: string | null; active?: boolean }>();
    if (b.active !== undefined && typeof b.active !== "boolean") throw bad("active must be true or false");
    const set = {
      ...(b.label !== undefined ? { label: labelOf(b.label)! } : {}),
      ...(b.table !== undefined ? { table: tableName(b.table) } : {}),
      ...(b.active !== undefined ? { active: b.active } : {}),
    };
    if (!Object.keys(set).length) throw bad("Nothing to change: send label, table or active");
    const next = { ...q, ...set };
    const clash = async () => {
      if (!next.active || next.table === null) return;
      const [other] = await db.select({ token: qrCodes.token }).from(qrCodes).where(and(eq(qrCodes.branchId, q.branchId), eq(qrCodes.table, next.table), eq(qrCodes.active, true), ne(qrCodes.token, q.token)));
      if (other) throw new HTTPException(409, { message: `Table ${next.table} already has an active code. Switch that one off first.` });
    };
    await clash();
    let after: typeof qrCodes.$inferSelect;
    try {
      [after] = (await db.update(qrCodes).set(set).where(eq(qrCodes.token, q.token)).returning()) as [typeof qrCodes.$inferSelect];
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      throw new HTTPException(409, { message: `Table ${next.table} already has an active code. Switch that one off first.` });
    }
    // KV follows the row as saved, not this request's view of it.
    await sync(after, t.brandId, q);
    await audit(db, { ...actorOf(p), action: "update", entity: "qr_code", entityId: q.token, brandId: t.brandId, branchId: t.branchId, before: q, after: set });
    return c.json(view(after));
  });

  const cardOf = async (q: typeof qrCodes.$inferSelect): Promise<QrCard> => {
    const row = await getBranchWithBrand(db, q.branchId);
    return { url: urlOf(q.token), title: q.table ? `Table ${q.table}` : q.label || "Menu", subtitle: `${row!.brand.nameEn} · ${row!.branch.nameEn}` };
  };

  /** One code as svg, png or pdf. ?caption=1 adds the label under the SVG; ?scale= sets PNG pixels per module (4–40). */
  app.get("/qr/:token/:file{code\\.(svg|png|pdf)}", async (c) => {
    const p = merchant(c);
    const { q, t } = await codeTarget(c, p);
    demand(p, "catalog.view", t);
    const ext = c.req.param("file").split(".")[1]!;
    const name = `menu-qr-${q.table ? `table-${q.table}` : q.token}`.replace(/[^a-zA-Z0-9-]/g, "-");
    const headers = (type: string) => ({ "content-type": type, "content-disposition": `inline; filename="${name}.${ext}"`, "cache-control": "private, max-age=0" });
    if (ext === "svg") return c.body(qrSvg(urlOf(q.token), c.req.query("caption") ? { caption: (await cardOf(q)).title } : {}), 200, headers("image/svg+xml"));
    if (ext === "png") {
      const scale = Math.min(Math.max(Number(c.req.query("scale")) || 8, 4), 40);
      return c.body((await qrPng(urlOf(q.token), scale)) as unknown as ArrayBuffer, 200, headers("image/png"));
    }
    return c.body(qrPdf([await cardOf(q)]) as unknown as ArrayBuffer, 200, headers("application/pdf"));
  });

  /** A PDF sheet of table cards for the branch: every active code, or ?tokens=a,b,c. */
  app.get("/branches/:branchId/qr/sheet.pdf", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const only = c.req.query("tokens")?.split(",").filter(Boolean);
    const rows = await db
      .select()
      .from(qrCodes)
      .where(and(eq(qrCodes.branchId, t.branchId), eq(qrCodes.active, true), ...(only ? [inArray(qrCodes.token, only)] : [])))
      .orderBy(asc(qrCodes.createdAt), asc(qrCodes.token));
    if (!rows.length) throw new HTTPException(404, { message: "No active QR codes to print" });
    const byTable = (a: (typeof rows)[number], b: (typeof rows)[number]) => (a.table ?? "").localeCompare(b.table ?? "", "en", { numeric: true });
    const cards = await Promise.all(rows.sort(byTable).map(cardOf));
    return c.body(qrPdf(cards) as unknown as ArrayBuffer, 200, { "content-type": "application/pdf", "content-disposition": `inline; filename="menu-qr-codes.pdf"` });
  });
}
