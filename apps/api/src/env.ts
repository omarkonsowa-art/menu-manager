import type { DeliveryQuoter } from "./online-orders";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Db } from "@menu/db";
import type { Principal } from "./auth/access";
import type { AuditActor } from "./audit";
import type { Mailer } from "./email/mailer";
import type { AiImport } from "./ai-import";
import type { MenuStore } from "./store";
import type { UsageSources } from "./ops-usage";
import type { DispatchMaps } from "./dispatch-maps";
import type { LiveUpdates } from "./live";
import type { SignInConfig } from "./customer-auth";
import type { PushSender } from "./customer-push";
import type { PaymentsConfig } from "./payments";

export interface ApiDeps {
  db: Db;
  store: MenuStore;
  /** Base URL of the guest menu, used to build QR links. */
  guestBaseUrl: string;
  /** Sends invitations and password resets. */
  mailer: Mailer;
  /** Base URL of the dashboard, used in email links (…/accept-invite?token=, …/reset-password?token=). */
  appBaseUrl: string;
  /** Send the session cookie only over HTTPS. True in production; false for local http. */
  secureCookies?: boolean;
  /** Bearer token for the synthetic uptime checker (/api/ops/*). Unset = those endpoints don't exist. */
  opsToken?: string;
  /** Bearer token for the scheduler calling /api/internal/* (scheduled releases). Unset = refused. */
  internalToken?: string;
  /** Reading PDFs and photos with Claude. Missing: those uploads are refused. */
  ai?: AiImport | null;
  /** Read-only usage from Cloudflare and Neon for the cost page. Missing: the page estimates instead. */
  usage?: UsageSources;
  /** Crumb Dispatch maps and travel times. Missing: straight-line estimates and no basemap. */
  maps?: DispatchMaps;
  /** Base URL of Crumb Dispatch customer tracking (apps/dispatch-track), for links. Missing: links can't be issued. */
  trackBaseUrl?: string;
  /** Crumb Dispatch live updates (apps/dispatch-live). Missing: nothing is pushed and sockets answer 503. */
  live?: LiveUpdates;
  /** Push notifications and Live Activities for guests following an order (customer-push.ts). Missing: none are sent. */
  push?: PushSender;
  /** Guests paying online (payments.ts): Paymob, or the free test page on staging. Missing: cash only. */
  payments?: PaymentsConfig;
  /** Delivery fee and area for online orders. Missing: delivery zones decide (zonesQuoter); tests pass their own. */
  deliveryQuoter?: DeliveryQuoter;
  /**
   * Crumb Dispatch test mode: made-up orders and drivers for trying the console. Staging only; see
   * testModeOn in dispatch-test-data.ts. Off or missing: its routes don't exist.
   */
  dispatchTestMode?: boolean;
  /**
   * Lets a multi-branch publish be told to fail on purpose (body `failureTest: true`), to check on
   * staging that nothing stays half published. Staging only (PUBLISH_FAILURE_TEST, see stagingFlagOn).
   */
  publishFailureTest?: boolean;
  /** Guest app phone sign-in: the SMS/WhatsApp sender, or staging test mode. Missing: sign-in answers 503. */
  signIn?: SignInConfig;
  /** Fetches POS photos (Foodics image links) for copying into dish photos. Default: global fetch. */
  photoFetch?: typeof fetch;
}

export type AppEnv = { Variables: { principal: Principal | null; sessionToken: string | null } };
export type Ctx = Context<AppEnv>;

/**
 * The signed-in restaurant-side person. Platform accounts are refused (they only use the platform
 * console) unless they read under a support grant, where the session middleware only lets GETs through.
 */
export function merchant(c: Ctx): Principal {
  const p = c.get("principal");
  if (!p) throw new HTTPException(401, { message: "Sign in first" });
  if (p.support) return p;
  if (p.user.kind !== "merchant" || !p.user.organizationId) throw new HTTPException(403, { message: "Platform accounts can't change restaurant data" });
  if (p.organizationSuspended) throw new HTTPException(403, { message: "Your organization's access has been suspended by the platform. Contact support to restore it." });
  return p;
}

/** The signed-in platform admin. `superOnly` limits the route to super admins. */
export function platform(c: Ctx, superOnly = false): Principal {
  const p = c.get("principal");
  if (!p) throw new HTTPException(401, { message: "Sign in first" });
  if (p.user.kind !== "platform") throw new HTTPException(403, { message: "Only platform admins can do this" });
  if (superOnly && p.user.platformRole !== "super_admin") throw new HTTPException(403, { message: "Only a super admin can do this" });
  return p;
}

export const actorOf = (p: Principal): AuditActor => ({
  actor: p.user.id,
  actorKind: p.user.kind,
  organizationId: p.user.organizationId,
});
