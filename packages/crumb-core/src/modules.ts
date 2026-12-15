/**
 * Which Crumb module a capability belongs to, so an organization only sees and grants the
 * capabilities of the modules it has switched on. Today's menu capabilities keep their names
 * (no renames, nothing stored changes); new modules prefix theirs, e.g. "dispatch.assign".
 */
import type { CrumbModule } from "./events";

/** Organization, people and audit capabilities that every module shares. */
const CORE_CAPABILITIES = new Set([
  "org.manage",
  "brand.manage",
  "branch.manage",
  "access.grant",
  "roles.manage",
  "notifications.manage",
  "data.export",
  "org.delete",
  // Customers are Core records shared by every module (orders, delivery, care).
  "customers.view",
  "audit.view",
  // Orders are Core records every module shares; taking them by phone or WhatsApp is a Core right.
  "orders.take",
  // Receiving and preparing them at the branch, whatever the source.
  "orders.prepare",
  // Giving back money paid online (Owners only to start; others get it from an Owner).
  "orders.refund",
]);

const PREFIXED: CrumbModule[] = ["dispatch", "pack", "pos", "stock", "kitchen", "care", "service", "reputation", "control", "intelligence", "loyalty"];

export function moduleOfCapability(capability: string): CrumbModule {
  if (CORE_CAPABILITIES.has(capability)) return "core";
  const prefix = capability.split(".")[0] as CrumbModule;
  if (PREFIXED.includes(prefix)) return prefix;
  // Everything else is one of Crumb Menu's capabilities (catalog.*, menu.*, publish, qr.manage, ...).
  return "menu";
}

/** The capabilities an organization can use, given the modules it has. Core is always on. */
export function capabilitiesForModules<C extends string>(all: readonly C[], active: readonly CrumbModule[]): C[] {
  const on = new Set<CrumbModule>(["core", ...active]);
  return all.filter((c) => on.has(moduleOfCapability(c)));
}
