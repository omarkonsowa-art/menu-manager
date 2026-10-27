import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { eq } from "drizzle-orm";
import { emptyBrandKit, readBrandKit, type BrandKit, type DesignDraft } from "@menu/core";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { brandTarget, can, demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { brands } = schema;

/**
 * The brand kit (Branding page): colour palettes and fonts kept per brand for Menu Design to pick
 * from. Logos are the media library's Logos folder (routes/media.ts). The kit never reaches guests
 * by itself, so saving it needs no approval: only branding.edit, the same as editing the design.
 */
export function registerBrandKitRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  /** The kit, whether the caller may change it, and which library logos the draft design shows. */
  app.get("/brands/:brandId/brand-kit", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    const [brand] = await db.select({ kit: brands.brandKit, design: brands.design }).from(brands).where(eq(brands.id, t.brandId!));
    const branding = (brand?.design as DesignDraft | null)?.branding;
    return c.json({
      kit: (brand?.kit as BrandKit | null) ?? emptyBrandKit(),
      canEdit: can(p, "branding.edit", t),
      logosInUse: {
        main: branding?.logoUrl ?? null,
        dark: branding?.logo?.darkUrl ?? null,
        icon: branding?.logo?.iconUrl ?? null,
      },
    });
  });

  /** Replace the kit: { palettes, fonts }. */
  app.put("/brands/:brandId/brand-kit", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "branding.edit", t);
    const read = readBrandKit(await c.req.json().catch(() => null));
    if (!read.kit) throw new HTTPException(400, { message: read.problems.join(". ") });
    const [before] = await db.select({ kit: brands.brandKit }).from(brands).where(eq(brands.id, t.brandId!));
    await db.update(brands).set({ brandKit: read.kit }).where(eq(brands.id, t.brandId!));
    await audit(db, {
      ...actorOf(p),
      action: "brand_kit.update",
      entity: "brand",
      entityId: t.brandId!,
      before: before?.kit ?? null,
      after: read.kit,
    });
    return c.json({ kit: read.kit });
  });
}
