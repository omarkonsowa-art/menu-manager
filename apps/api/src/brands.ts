import type { Theme } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { audit, type AuditActor } from "./audit";
import { newId, newQrToken } from "./ids";

export const DEFAULT_THEME: Theme = {
  primary: "#9a3412",
  background: "#fdf8f3",
  surface: "#ffffff",
  text: "#1c1917",
  fontEn: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
  fontAr: "'Noto Kufi Arabic', 'Segoe UI', Tahoma, sans-serif",
};

export interface BrandInput {
  slug: string;
  nameEn: string;
  nameAr: string;
  notice?: { en: string; ar: string };
}

/** Used by Owners in the dashboard and by the platform console when setting up a new organization. */
export async function createBrand(db: Db, organizationId: string, b: BrandInput, by: AuditActor) {
  const row = { id: newId("brd"), organizationId, slug: b.slug, nameEn: b.nameEn, nameAr: b.nameAr, theme: DEFAULT_THEME, notice: b.notice ?? null };
  await db.insert(schema.brands).values(row);
  await audit(db, { ...by, organizationId, action: "create", entity: "brand", entityId: row.id, after: row });
  return row;
}

/** A new branch with its first QR code ("Tables"). Used by the Branches page and by POS imports. */
export async function createBranch(db: Db, brandId: string, b: { slug: string; nameEn: string; nameAr: string }, by: AuditActor) {
  const row = { id: newId("brn"), brandId, slug: b.slug, nameEn: b.nameEn, nameAr: b.nameAr };
  await db.insert(schema.branches).values(row);
  const token = newQrToken();
  await db.insert(schema.qrCodes).values({ token, branchId: row.id, label: "Tables" });
  await audit(db, { ...by, action: "create", entity: "branch", entityId: row.id, after: row });
  return { ...row, qrToken: token };
}
