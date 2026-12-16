import type { CrumbModule } from "@crumb/core";

/**
 * Capabilities and starter roles, as agreed in the permissions plan
 * (project files: permissions/roles-and-approvals.md, sections 3 and 4).
 *
 * A role is just a list of these strings. Owners combine them into custom roles in the Team screen,
 * so adding a capability here is the only code change a new permission needs.
 */
export const CAPABILITIES = {
  // Organization
  "org.manage": "Organization settings and legal entities",
  "brand.manage": "Create, rename and archive brands",
  "branch.manage": "Create, clone and archive branches",
  "access.grant": "Invite people and give or remove their access",
  "roles.manage": "Create and edit roles and approval rules",
  "notifications.manage": "Choose who is notified of what",
  "data.export": "Export all organization data",
  "org.delete": "Delete the organization",
  // Customers (Crumb Core)
  "customers.view": "Look up customers by phone, with their addresses and recent orders",
  // Catalog
  "catalog.view": "See the brand catalog",
  "catalog.edit": "Edit products, categories, modifiers, names, descriptions and images",
  "price.edit": "Change master prices",
  "media.upload": "Upload images",
  "import.run": "Import menus from Excel, CSV or PDF into a draft",
  // Branch content
  "branch.assign": "Switch products on or off for a branch",
  "branch.price.edit": "Set branch price overrides",
  "menu.edit": "Create and structure menus",
  "menu.arrange": "Arrange sections and items in a branch",
  "menu.schedule": "Set menu and release schedules",
  // Availability
  "availability.submit": "Mark items sold out, for approval",
  "availability.publish": "Mark items sold out, live immediately",
  // Promotions
  "promotion.edit": "Create and edit promotions",
  "promotion.zero_price": "Create offers that make an item free",
  // Branding
  "branding.edit": "Change template, fonts, colors and layout",
  "banner.edit": "Change banners and social links",
  // Approval
  "approve.availability": "Approve sold-out changes",
  "approve.price": "Approve price changes",
  "approve.promotion": "Approve promotions",
  "approve.catalog": "Approve catalog changes",
  "approve.menu": "Approve menu changes",
  "approve.branding": "Approve branding changes",
  // Publishing
  publish: "Publish approved changes to the live menu",
  "menu.rollback": "Roll back to an earlier published menu",
  // QR and domains
  "qr.manage": "Create, name and disable QR links",
  "domains.manage": "Manage custom domains",
  // Insights
  "analytics.view": "See analytics",
  "analytics.export": "Download analytics",
  "analytics.ip.view": "See raw IP records",
  "audit.view": "See the audit log",
  // Crumb Dispatch (offered only to organizations that have it; Dispatch PRD section 61)
  "dispatch.view": "See live dispatch: orders, drivers and runs",
  "dispatch.assign": "Assign orders to drivers and accept recommendations",
  "dispatch.batch": "Build and change batches and routes",
  "dispatch.batch.break": "Break locked batches and force reassignment",
  "dispatch.warning.override": "Override critical dispatch warnings",
  "dispatch.courier.book": "Book external couriers",
  "dispatch.policy.edit": "Change dispatch, SLA, zone and fleet settings",
  "dispatch.drivers.manage": "Add drivers, set their branches and PINs, and take them off the fleet",
  "dispatch.cod.limit": "Change drivers' cash-on-delivery limits",
  "dispatch.cod.close": "Close cash-on-delivery discrepancies",
  "dispatch.fleet.multi_branch": "See and use the fleet across branches",
  // Crumb Loyalty (offered only to organizations that have it)
  "loyalty.manage": "Set up the loyalty program: rewards, XP, streaks, levels and ranks",
  "loyalty.redeem": "Confirm and hand over guests' rewards, and look up reward codes",
  "loyalty.adjust": "Correct a guest's tokens or XP, with a reason",
  // Orders (Crumb Core)
  "orders.take": "Take phone and WhatsApp orders, and change or cancel them",
  "orders.prepare": "Receive the branch's incoming orders and mark them preparing, ready and handed over",
  "orders.refund": "Give back money a guest paid online, in full or in part",
} as const;

export type Capability = keyof typeof CAPABILITIES;

export const isCapability = (c: unknown): c is Capability => typeof c === "string" && c in CAPABILITIES;

const ALL = Object.keys(CAPABILITIES) as Capability[];
const APPROVE_ALL = ALL.filter((c) => c.startsWith("approve."));

export interface StarterRole {
  key: string;
  /** The Crumb module the role belongs to; it is created once the organization has that module. Default: menu. */
  module?: CrumbModule;
  name: string;
  description: string;
  capabilities: Capability[];
  /** Locked roles cannot be edited and are only granted from the platform console. */
  locked?: boolean;
}

/** Ticked cells of the starter role table. The "off by default" cells are left for Owners to add. */
export const STARTER_ROLES: StarterRole[] = [
  {
    key: "owner",
    name: "Owner",
    description: "Everything in the organization. Owner accounts are created by the platform super admin.",
    capabilities: ALL.filter((c) => c !== "analytics.ip.view"),
    locked: true,
  },
  {
    key: "brand_manager",
    name: "Brand manager",
    description: "Runs the catalog, menus, prices and promotions of assigned brands.",
    capabilities: [
      "branch.manage", "access.grant", "notifications.manage",
      "catalog.view", "catalog.edit", "price.edit", "media.upload", "import.run",
      "branch.assign", "branch.price.edit", "menu.edit", "menu.arrange", "menu.schedule",
      "availability.submit", "availability.publish",
      "promotion.edit", "branding.edit", "banner.edit",
      ...APPROVE_ALL, "publish", "menu.rollback", "qr.manage",
      "analytics.view", "analytics.export", "audit.view", "orders.prepare",
    ],
  },
  {
    key: "branch_manager",
    name: "Branch manager",
    description: "Runs assigned branches: availability, branch prices, arrangement and publishing.",
    capabilities: [
      "catalog.view", "branch.assign", "branch.price.edit", "menu.arrange",
      "availability.submit", "availability.publish", "approve.availability",
      "publish", "analytics.view", "orders.prepare",
    ],
  },
  {
    key: "marketing",
    name: "Marketing",
    description: "Branding, banners and promotions for assigned brands or branches.",
    capabilities: ["catalog.view", "media.upload", "promotion.edit", "branding.edit", "banner.edit", "analytics.view"],
  },
  {
    key: "staff",
    name: "Staff",
    description: "Marks items sold out or back in stock during service.",
    capabilities: ["availability.submit", "availability.publish", "orders.prepare"],
  },
  {
    key: "dispatcher",
    module: "dispatch",
    name: "Dispatcher",
    description: "Runs live delivery: takes phone and WhatsApp orders, assigns them, builds batches and handles standard exceptions.",
    capabilities: ["dispatch.view", "dispatch.assign", "dispatch.batch", "orders.take", "orders.prepare", "customers.view"],
  },
  {
    key: "dispatch_supervisor",
    module: "dispatch",
    name: "Dispatch supervisor",
    description: "Dispatcher rights plus breaking batches, overriding warnings, booking couriers and managing drivers.",
    capabilities: ["dispatch.view", "dispatch.assign", "dispatch.batch", "dispatch.batch.break", "dispatch.warning.override", "dispatch.courier.book", "dispatch.fleet.multi_branch", "dispatch.drivers.manage", "orders.take", "orders.prepare", "customers.view"],
  },
];
