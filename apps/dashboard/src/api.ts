import type { Localized, MenuSnapshot } from "@menu/core";

/** An API error with the server's plain-language message. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Calls the management API on the same origin; the session cookie identifies the person. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined || isForm ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(typeof json.error === "string" ? json.error : `Request failed (${res.status})`, res.status, json);
  return json as T;
}

export const get = <T,>(path: string) => api<T>("GET", path);

/* ----- shapes returned by the API ----- */

export interface User {
  id: string;
  email: string;
  name: string;
  kind: "merchant" | "platform";
  platformRole: "super_admin" | "platform_admin" | null;
  organizationId: string | null;
  status: "invited" | "active" | "disabled";
}

export interface Me {
  user: User;
  grants: { id: string; roleId: string; roleName: string; scopeType: "organization" | "brand" | "branch"; scopeId: string; expiresAt: string | null }[];
  capabilities: string[];
}

export interface Brand {
  id: string;
  organizationId: string;
  slug: string;
  nameEn: string;
  nameAr: string;
  currency: string;
}

export interface Branch {
  id: string;
  brandId: string;
  slug: string;
  nameEn: string;
  nameAr: string;
}

export interface Option {
  id: string;
  name: Localized;
  price: number;
}

export interface OptionGroup {
  id: string;
  kind: "size" | "choice" | "extra";
  name: Localized;
  options: Option[];
}

export interface Product {
  id: string;
  name: Localized;
  description: Localized;
  price: number | null;
  imageUrl: string | null;
  optionGroups: OptionGroup[];
}

export interface Catalog {
  products: Product[];
  categories: { id: string; name: Localized; productIds: string[] }[];
}

export interface BranchProduct extends Product {
  active: boolean;
  availability: "available" | "sold_out" | "hidden" | null;
  priceOverride: number | null;
  optionPriceOverrides: Record<string, number>;
  effectivePrice: number | null;
}

export type ChangeCategory = "price.master" | "price.branch" | "availability" | "catalog" | "menu";

export interface Change {
  category: ChangeCategory;
  text: string;
  productId?: string;
}

export interface ApprovalRequest {
  id: string;
  organizationId: string;
  branchId: string;
  changeHash: string;
  categories: ChangeCategory[];
  changes: Change[];
  note: string;
  status: "pending" | "approved" | "rejected" | "stale" | "published";
  requestedBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  createdAt: string;
}

export interface PendingChanges {
  livePublicationId: string | null;
  changes: Change[];
  categories: ChangeCategory[];
  needsApproval: ChangeCategory[];
  changeHash: string;
  approvalRequest: ApprovalRequest | null;
}

export interface Publication {
  id: string;
  branchId: string;
  snapshotKey: string;
  publishedBy: string;
  createdAt: string;
  kind?: string;
}

export interface QrCode {
  token: string;
  label: string;
  active: boolean;
  url: string;
}

export interface Role {
  id: string;
  name: string;
  description: string;
  capabilities: string[];
  locked: boolean;
  archivedAt: string | null;
  assigned: number;
}

export interface MemberGrant {
  id: string;
  roleId: string;
  roleName: string;
  scopeType: "organization" | "brand" | "branch";
  scopeId: string;
  scopeName?: string;
  expiresAt: string | null;
  expired: boolean;
}

export interface Member {
  user: User;
  grants: MemberGrant[];
}

export interface ApprovalRule {
  id: string;
  category: ChangeCategory;
  scopeType: "organization" | "brand" | "branch";
  scopeId: string;
  required: boolean;
  allowSelfApproval: boolean;
}

export interface ImportIssue {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  rows: number[];
}

export interface ImportJob {
  id: string;
  preview: {
    stats: { rows: number; products: number; categories: number; placements: number; options: number };
    issues: ImportIssue[];
    products: { importKey: string; name: Localized; price: number | null }[];
  };
}

export interface AuditEntry {
  id: string;
  actor: string;
  actorKind?: string;
  action: string;
  entity: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface Organization {
  id: string;
  name: string;
  brands: { id: string; nameEn: string; nameAr: string; slug: string }[];
}

export interface Owner {
  user: User;
  scope: "all_brands" | string[];
}

export type { MenuSnapshot };
