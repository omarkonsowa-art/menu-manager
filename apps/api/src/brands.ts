import type { Theme } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { audit, type AuditActor } from "./audit";
import { newId } from "./ids";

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
