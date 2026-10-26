import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  DROPOFF_MINUTES,
  GPS_STALE_AFTER_MS,
  TIMELINE,
  customerDriverPosition,
  customerStatus,
  driverFirstName,
  estimateTravel,
  etaRange,
  isDelayed,
  isTerminal,
  DELIVERY,
  predictedDeliveryAt,
  timelineStep,
  instructionsEditable,
  locationChange,
  MAX_LOCATION_UPDATES,
  pinVisible,
  type CustomerStatus,
  type EtaStage,
  type LatLng,
  type Vehicle,
} from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { activeModules } from "./accounts";
import { newSecret } from "./auth/sessions";
import { feedbackPrompt } from "./dispatch-feedback";
import { settingValues } from "./dispatch-fleet";
import { travelMinutes } from "./dispatch-travel";
import { sha256 } from "./ids";

const {
  branches,
  brands,
  coreAddresses,
  coreBranchLocations,
  coreLocations,
  coreOrderItems,
  coreOrders,
  coreStaff,
  dispatchAssignments,
  dispatchDeliveryTasks,
  dispatchDriverLocations,
  dispatchDrivers,
  dispatchExceptions,
  dispatchLocationUpdates,
  dispatchStops,
  dispatchTrackingLinks,
} = schema;

/*
 * Customer tracking (vault: specs/Crumb Dispatch Customer PRD). A dispatcher issues a link; the
 * customer opens it with no account. trackingView builds everything the page shows from the shared
 * Dispatch state, and is the only thing that decides what a customer sees: no run, other stop,
 * internal note, SLA, score or staff detail leaves it (sections 15, 16, 65, 66).
 */

const fail = (status: 400 | 404 | 409 | 410, message: string) => Object.assign(new Error(message), { status });

/** A link works at most this long, whatever happens to the order. */
export const TRACK_LINK_MAX_DAYS = 30;
const DAY = 86_400_000;

/** Issues a new link for a task still on its way. Returns the token once; only its hash is kept. */
export async function issueTrackingLink(db: Db, organizationId: string, taskId: string, createdBy: string): Promise<{ token: string; expiresAt: Date }> {
  const [task] = await db.select().from(dispatchDeliveryTasks).where(and(eq(dispatchDeliveryTasks.id, taskId), eq(dispatchDeliveryTasks.organizationId, organizationId)));
  if (!task) throw fail(404, "Delivery task not found");
  if (isTerminal(DELIVERY, task.deliveryState)) throw fail(409, `This order is already ${task.deliveryState}`);
  const token = newSecret();
  const expiresAt = new Date(Date.now() + TRACK_LINK_MAX_DAYS * DAY);
  await db.insert(dispatchTrackingLinks).values({ tokenHash: await sha256(token), organizationId, deliveryTaskId: taskId, expiresAt, createdBy });
  return { token, expiresAt };
}

/** Ends every link of a task (sent to the wrong number, say). Returns how many were live. */
export async function revokeTrackingLinks(db: Db, organizationId: string, taskId: string): Promise<number> {
  const rows = await db
    .update(dispatchTrackingLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(dispatchTrackingLinks.organizationId, organizationId), eq(dispatchTrackingLinks.deliveryTaskId, taskId), isNull(dispatchTrackingLinks.revokedAt)))
    .returning({ t: dispatchTrackingLinks.tokenHash });
  return rows.length;
}

type Task = typeof dispatchDeliveryTasks.$inferSelect;
type DeliveryInstructions = schema.DeliveryInstructions;

/** Where a task is dropped off: the customer's corrected point, else the Core address's own point. */
export function dropoffPoint(task: { dropoffLat: number | null; dropoffLng: number | null }, address: { lat: number | null; lng: number | null } | null): LatLng | null {
  if (task.dropoffLat != null && task.dropoffLng != null) return { lat: task.dropoffLat, lng: task.dropoffLng };
  return address?.lat != null && address.lng != null ? { lat: address.lat, lng: address.lng } : null;
}

/** When an ended order ended, for the link's after-life (section 60). */
const endedAt = (t: Task) => (isTerminal(DELIVERY, t.deliveryState) ? (t.deliveredAt ?? t.updatedAt) : null);

/**
 * The delivery task behind a token, or an error: 404 for a token that never existed, 410 for one
 * that was revoked, ran out, or whose order ended more than dispatch.track_days ago.
 */
export async function taskForToken(db: Db, token: string, now = new Date()): Promise<{ task: Task; tokenHash: string }> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw fail(404, "Tracking link not found");
  const tokenHash = await sha256(token);
  const [row] = await db.select({ link: dispatchTrackingLinks, task: dispatchDeliveryTasks }).from(dispatchTrackingLinks).innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchTrackingLinks.deliveryTaskId)).where(eq(dispatchTrackingLinks.tokenHash, tokenHash));
  if (!row) throw fail(404, "Tracking link not found");
  const expired = () => fail(410, "This tracking link has expired");
  if (row.link.revokedAt || row.link.expiresAt <= now) throw expired();
  if (!(await activeModules(db, row.task.organizationId)).includes("dispatch")) throw expired();
  const ended = endedAt(row.task);
  if (ended) {
    const days = (await settingValues(db, row.task.organizationId, row.task.branchId))["dispatch.track_days"];
    if (ended.getTime() + days * DAY <= now.getTime()) throw expired();
  }
  return { task: row.task, tokenHash };
}

/** Counts an open (section 62). Never fails the page. */
export async function noteOpened(db: Db, tokenHash: string, now = new Date()) {
  const [link] = await db.select({ opens: dispatchTrackingLinks.opens, first: dispatchTrackingLinks.firstOpenedAt }).from(dispatchTrackingLinks).where(eq(dispatchTrackingLinks.tokenHash, tokenHash));
  if (!link) return;
  await db
    .update(dispatchTrackingLinks)
    .set({ opens: link.opens + 1, firstOpenedAt: link.first ?? now, lastOpenedAt: now })
    .where(eq(dispatchTrackingLinks.tokenHash, tokenHash));
}

/** What the page says beside the status, when something needs the customer to know (sections 9, 32, 35, 36, 38, 68). */
export type TrackNotice =
  | "delayed"
  | "driver_trying_to_reach_you"
  | "driver_cant_find_you"
  | "unexpected_delay"
  | "other_delivery_first"
  | "location_unavailable"
  /** A moved drop-off point waits for the dispatcher (section 24). */
  | "confirming_location"
  /** No usable point for the address: the customer is asked to share theirs before the driver leaves (section 26). */
  | "share_location"
  /** The customer answered "I'm coming"; the driver and dispatcher see it too (section 33). */
  | "coming";

export interface TrackingView {
  brand: { name: { en: string; ar: string }; accent: string | null; defaultLocale: string; currency: string };
  branch: { name: { en: string; ar: string }; phone: string | null; whatsapp: string | null };
  order: {
    number: string;
    placedAt: string;
    items: { name: string; quantity: number; options: string[] }[];
    total: number;
    /** paid, cash due at the door (with amountDue), or card at the door. Null when the source didn't say. */
    payment: { kind: "paid" | "cash" | "card"; amountDue: number } | null;
  };
  status: CustomerStatus;
  /** Index into `timeline`. */
  step: number;
  timeline: readonly string[];
  notices: TrackNotice[];
  /** The arrival window, while there is one to give. */
  eta: { earliest: string; latest: string } | null;
  deliveredAt: string | null;
  driver: { firstName: string | null; vehicle: Vehicle; phone: string | null } | null;
  /** Only once the order is on the way, the driver's next stop is this customer, and the map is on. */
  map: { driver: (LatLng & { approximate: boolean; recordedAt: string }) | null; destination: LatLng | null } | null;
  /** What the customer may change now (sections 22, 23 and 33). */
  can: { shareLocation: boolean; editInstructions: boolean; sayComing: boolean };
  instructions: DeliveryInstructions;
  /** The delivery PIN to give the driver, only while the food is on its way (sections 28 and 29). */
  pin: string | null;
  /** "How was your order?" after delivery (section 47): when to ask, and the answer once given. */
  feedback: { askAt: string | null; given: "great" | "okay" | "not_good" | null };
  updatedAt: string;
}

/** Short order numbers as they are; long source ids (UUIDs) by their last 6 characters. */
const orderNumber = (ref: string) => (ref.length <= 12 ? ref : ref.slice(-6).toUpperCase());

/** Everything the tracking page shows for one task, as the customer may see it. */
export async function trackingView(db: Db, task: Task, now = new Date()): Promise<TrackingView> {
  const settings = await settingValues(db, task.organizationId, task.branchId);
  const [o] = await db
    .select({ order: coreOrders, address: { lat: coreAddresses.lat, lng: coreAddresses.lng }, brand: brands, branch: branches })
    .from(coreOrders)
    .innerJoin(branches, eq(branches.id, coreOrders.branchId))
    .innerJoin(brands, eq(brands.id, branches.brandId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(eq(coreOrders.id, task.orderId));
  if (!o) throw fail(404, "Tracking link not found");
  const items = await db.select().from(coreOrderItems).where(eq(coreOrderItems.orderId, task.orderId)).orderBy(asc(coreOrderItems.sort));
  const destination = dropoffPoint(task, o.address);
  const [branchPoint] = await db
    .select({ lat: coreLocations.lat, lng: coreLocations.lng })
    .from(coreBranchLocations)
    .innerJoin(coreLocations, eq(coreLocations.id, coreBranchLocations.locationId))
    .where(eq(coreBranchLocations.branchId, task.branchId));
  const pickupPoint: LatLng | null = branchPoint?.lat != null && branchPoint.lng != null ? { lat: branchPoint.lat, lng: branchPoint.lng } : null;

  // Only a locked or active assignment is a driver the customer may know about (section 9: no soft ones).
  const committed = ["assigned", "at_pickup", "picked_up", "at_customer"].includes(task.deliveryState) || task.deliveryState === "delivered";
  const [assignment] = committed
    ? await db
        .select()
        .from(dispatchAssignments)
        .where(and(eq(dispatchAssignments.deliveryTaskId, task.id), inArray(dispatchAssignments.state, ["locked", "active", "completed"])))
        .orderBy(desc(dispatchAssignments.updatedAt))
        .limit(1)
    : [];
  const [driverRow] = assignment
    ? await db.select({ driver: dispatchDrivers, name: coreStaff.name, phone: coreStaff.phone }).from(dispatchDrivers).innerJoin(coreStaff, eq(coreStaff.id, dispatchDrivers.staffId)).where(eq(dispatchDrivers.id, assignment.driverId))
    : [];
  const vehicle = (driverRow?.driver.vehicle ?? "motorbike") as Vehicle;
  const onTheWay = task.deliveryState === "picked_up" || task.deliveryState === "at_customer";
  const [gps] =
    driverRow && !isTerminal(DELIVERY, task.deliveryState)
      ? await db
          .select()
          .from(dispatchDriverLocations)
          .where(and(eq(dispatchDriverLocations.driverId, driverRow.driver.id), gt(dispatchDriverLocations.recordedAt, new Date(now.getTime() - DAY))))
          .orderBy(desc(dispatchDriverLocations.recordedAt))
          .limit(1)
      : [];
  const gpsFresh = !!gps && now.getTime() - gps.recordedAt.getTime() <= GPS_STALE_AFTER_MS;

  // Drop-offs still ahead of this one on the run. Their places are used for the ETA only, never shown.
  let before: (LatLng | null)[] = [];
  if (assignment && onTheWay) {
    const stops = await db
      .select({ taskId: dispatchStops.deliveryTaskId, completedAt: dispatchStops.completedAt, state: dispatchDeliveryTasks.deliveryState, dropoffLat: dispatchDeliveryTasks.dropoffLat, dropoffLng: dispatchDeliveryTasks.dropoffLng, lat: coreAddresses.lat, lng: coreAddresses.lng })
      .from(dispatchStops)
      .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchStops.deliveryTaskId))
      .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
      .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
      .where(and(eq(dispatchStops.runId, assignment.runId), eq(dispatchStops.kind, "dropoff")))
      .orderBy(asc(dispatchStops.sequence));
    const ahead = stops.filter((s) => !s.completedAt && !isTerminal(DELIVERY, s.state as Task["deliveryState"]));
    const mine = ahead.findIndex((s) => s.taskId === task.id);
    before = (mine > 0 ? ahead.slice(0, mine) : []).map((s) => dropoffPoint(s, s));
  }
  const othersFirst = before.length;

  // Opening the page never costs a maps request: the branch-to-customer leg uses the order's maps
  // snapshot when it has one, and everything else (the driver's GPS, other stops) straight lines.
  const minutes = (a: LatLng, b: LatLng) => estimateTravel(a, b, vehicle).seconds / 60;
  let estimate: Date | null = null;
  let stage: EtaStage = "before_assignment";
  if (task.deliveryState === "picked_up") {
    stage = "picked_up";
    const start = gps ? { lat: gps.lat, lng: gps.lng } : pickupPoint;
    if (start && destination) {
      let at = start;
      let total = 0;
      for (const p of before) {
        // A stop with no coordinates counts as half the flat travel estimate.
        total += (p ? minutes(at, p) : settings["dispatch.travel_minutes"] / 2) + DROPOFF_MINUTES;
        if (p) at = p;
      }
      estimate = new Date(now.getTime() + (total + minutes(at, destination)) * 60_000);
    } else estimate = predictedDeliveryAt(task, now, travelMinutes(task, settings["dispatch.travel_minutes"]));
  } else if (task.deliveryState === "planning" || task.deliveryState === "assigned" || task.deliveryState === "at_pickup") {
    stage = task.deliveryState === "planning" ? "before_assignment" : "assigned";
    const travel = task.travelSeconds != null ? task.travelSeconds / 60 : pickupPoint && destination ? minutes(pickupPoint, destination) : settings["dispatch.travel_minutes"];
    estimate = predictedDeliveryAt(task, now, travel);
    // An assigned driver still has to reach the branch.
    if (stage === "assigned" && gps && pickupPoint && task.deliveryState === "assigned") {
      const driverAt = now.getTime() + minutes({ lat: gps.lat, lng: gps.lng }, pickupPoint) * 60_000;
      estimate = new Date(Math.max(estimate.getTime(), driverAt + travel * 60_000));
    }
  }
  const eta = estimate ? etaRange(stage, estimate, now, stage === "picked_up" && !gpsFresh) : null;
  const minutesAway = estimate ? (estimate.getTime() - now.getTime()) / 60_000 : null;
  const status = customerStatus(task, othersFirst ? null : minutesAway);

  const notices: TrackNotice[] = [];
  if (estimate && isDelayed(estimate, task.slaTargetAt, settings["dispatch.track_delay_minutes"])) notices.push("delayed");
  if (!isTerminal(DELIVERY, task.deliveryState)) {
    const open = await db
      .select({ category: dispatchExceptions.category })
      .from(dispatchExceptions)
      .where(and(eq(dispatchExceptions.organizationId, task.organizationId), inArray(dispatchExceptions.state, ["open", "acknowledged"]), eq(dispatchExceptions.deliveryTaskId, task.id)));
    const breakdown = driverRow
      ? await db
          .select({ category: dispatchExceptions.category })
          .from(dispatchExceptions)
          .where(and(eq(dispatchExceptions.driverId, driverRow.driver.id), eq(dispatchExceptions.category, "driver_breakdown"), inArray(dispatchExceptions.state, ["open", "acknowledged"])))
      : [];
    const cats = new Set([...open, ...breakdown].map((e) => e.category));
    if (cats.has("customer_unreachable")) notices.push(task.customerComingAt ? "coming" : "driver_trying_to_reach_you");
    if (cats.has("wrong_address")) notices.push("driver_cant_find_you");
    if (cats.has("driver_breakdown")) notices.push("unexpected_delay");
  }
  if (othersFirst && task.deliveryState === "picked_up") notices.push("other_delivery_first");

  const showMap = onTheWay && settings["dispatch.track_live_map"] && !othersFirst;
  if (showMap && !gpsFresh) notices.push("location_unavailable");
  const editing = settings["dispatch.track_location_editing"] && !isTerminal(DELIVERY, task.deliveryState);
  const [pending] = editing
    ? await db.select({ id: dispatchLocationUpdates.id }).from(dispatchLocationUpdates).where(and(eq(dispatchLocationUpdates.deliveryTaskId, task.id), eq(dispatchLocationUpdates.state, "pending"))).limit(1)
    : [];
  if (pending) notices.push("confirming_location");
  else if (editing && !destination && !onTheWay) notices.push("share_location");
  const map = showMap ? { driver: gps && gpsFresh ? { ...customerDriverPosition({ lat: gps.lat, lng: gps.lng }, destination), recordedAt: gps.recordedAt.toISOString() } : null, destination } : null;

  const theme = o.brand.theme as { primary?: unknown } | null;
  const payment: TrackingView["order"]["payment"] =
    task.codAmount > 0 ? { kind: "cash", amountDue: task.codAmount } : o.order.paymentType === "online" ? { kind: "paid", amountDue: 0 } : o.order.paymentType === "card" ? { kind: "card", amountDue: o.order.total } : o.order.paymentType === "cash" ? { kind: "paid", amountDue: 0 } : null;

  return {
    brand: { name: { en: o.brand.nameEn, ar: o.brand.nameAr }, accent: typeof theme?.primary === "string" && /^#[0-9a-f]{3,8}$/i.test(theme.primary) ? theme.primary : null, defaultLocale: o.brand.defaultLocale, currency: o.brand.currency },
    branch: { name: { en: o.branch.nameEn, ar: o.branch.nameAr }, phone: o.branch.phone, whatsapp: o.branch.whatsapp },
    order: {
      number: orderNumber(o.order.externalRef),
      placedAt: o.order.placedAt.toISOString(),
      items: items.map((i) => ({ name: i.name, quantity: i.quantity, options: i.options.map((x) => x.name) })),
      total: o.order.total,
      payment,
    },
    status,
    step: timelineStep(status),
    timeline: TIMELINE,
    notices,
    eta: eta && task.deliveryState !== "at_customer" ? { earliest: eta.earliest.toISOString(), latest: eta.latest.toISOString() } : null,
    deliveredAt: task.deliveredAt?.toISOString() ?? null,
    driver: driverRow && !isTerminal(DELIVERY, task.deliveryState) ? { firstName: driverFirstName(driverRow.name), vehicle, phone: onTheWay && settings["dispatch.track_driver_calls"] ? driverRow.phone : null } : null,
    map,
    can: {
      shareLocation: editing,
      editInstructions: editing && instructionsEditable(task.deliveryState),
      sayComing: notices.includes("driver_trying_to_reach_you"),
    },
    instructions: task.instructions ?? {},
    pin: task.deliveryPin && !task.pinWaivedAt && pinVisible(task.deliveryState) ? task.deliveryPin : null,
    feedback: await feedbackPrompt(db, task, settings["dispatch.track_feedback"], settings["dispatch.track_feedback_delay_minutes"]),
    updatedAt: now.toISOString(),
  };
}

/** Tasks the driver is carrying now, whose tracking maps follow the driver. */
export async function driverTasksOnTheWay(db: Db, driverId: string): Promise<string[]> {
  const rows = await db
    .select({ id: dispatchDeliveryTasks.id })
    .from(dispatchAssignments)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
    .where(and(eq(dispatchAssignments.driverId, driverId), eq(dispatchAssignments.state, "active"), inArray(dispatchDeliveryTasks.deliveryState, ["picked_up", "at_customer"])));
  return rows.map((r) => r.id);
}

/* ----- what the customer may change (Customer PRD sections 22 to 26 and 33) ----- */

const editingOn = async (db: Db, task: Task) => {
  const settings = await settingValues(db, task.organizationId, task.branchId);
  if (!settings["dispatch.track_location_editing"]) throw fail(409, "The restaurant doesn't take changes here. Please call them.");
  return settings;
};

/** The point the task is delivered to now. */
async function currentPoint(db: Db, task: Task): Promise<LatLng | null> {
  const [o] = await db.select({ lat: coreAddresses.lat, lng: coreAddresses.lng }).from(coreOrders).leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId)).where(eq(coreOrders.id, task.orderId));
  return dropoffPoint(task, o ?? null);
}

/**
 * A drop-off point from the customer. Close to the current one (or with none yet) it applies at
 * once; farther it waits for a dispatcher and replaces any earlier one still waiting.
 */
export async function customerLocation(db: Db, task: Task, point: LatLng & { accuracyM?: number | null }): Promise<"applied" | "pending"> {
  const settings = await editingOn(db, task);
  return db.transaction(async (tx) => {
    // Lock the task so two quick sends can't both pass the count or both apply.
    const [fresh] = await tx.select().from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.id, task.id)).for("update");
    const sent = await tx.select({ id: dispatchLocationUpdates.id }).from(dispatchLocationUpdates).where(eq(dispatchLocationUpdates.deliveryTaskId, task.id));
    if (sent.length >= MAX_LOCATION_UPDATES) throw fail(409, "This order has had too many location changes. Please call the restaurant.");
    const change = locationChange(fresh!.deliveryState, await currentPoint(tx as Db, fresh!), point, settings["dispatch.track_auto_approve_meters"]);
    if (change.outcome === "refused") throw fail(409, "This order is already finished");
    await tx.update(dispatchLocationUpdates).set({ state: "replaced", decidedAt: new Date() }).where(and(eq(dispatchLocationUpdates.deliveryTaskId, task.id), eq(dispatchLocationUpdates.state, "pending")));
    await tx.insert(dispatchLocationUpdates).values({ organizationId: task.organizationId, deliveryTaskId: task.id, lat: point.lat, lng: point.lng, accuracyM: point.accuracyM ?? null, metersMoved: change.metersMoved, state: change.outcome });
    if (change.outcome === "applied") await tx.update(dispatchDeliveryTasks).set({ dropoffLat: point.lat, dropoffLng: point.lng, travelSeconds: null, travelSource: null, version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: new Date() }).where(eq(dispatchDeliveryTasks.id, task.id));
    return change.outcome;
  });
}

const INSTRUCTION_FIELDS = ["floor", "apartment", "landmark"] as const;

/** Floor, apartment, landmark and "call on arrival", before pickup. Empty fields are removed. */
export async function customerInstructions(db: Db, task: Task, input: Record<string, unknown>): Promise<DeliveryInstructions> {
  await editingOn(db, task);
  if (!instructionsEditable(task.deliveryState)) throw fail(409, "Your order is already on its way. Please call the restaurant or the driver.");
  const out: DeliveryInstructions = {};
  for (const k of INSTRUCTION_FIELDS) {
    const v = input[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== "string") throw fail(400, `${k} must be text`);
    const clean = v.replace(/\s+/g, " ").trim().slice(0, k === "landmark" ? 200 : 40);
    if (clean) out[k] = clean;
  }
  if (input.callOnArrival === true) out.callOnArrival = true;
  await db
    .update(dispatchDeliveryTasks)
    .set({ instructions: out, version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: new Date() })
    .where(eq(dispatchDeliveryTasks.id, task.id));
  return out;
}

/** "I'm coming", only while the driver is trying to reach the customer. */
export async function customerComing(db: Db, task: Task): Promise<void> {
  const [open] = await db
    .select({ id: dispatchExceptions.id })
    .from(dispatchExceptions)
    .where(and(eq(dispatchExceptions.deliveryTaskId, task.id), eq(dispatchExceptions.category, "customer_unreachable"), inArray(dispatchExceptions.state, ["open", "acknowledged"])));
  if (!open) throw fail(409, "Your driver isn't waiting for you right now");
  await db.update(dispatchDeliveryTasks).set({ customerComingAt: new Date(), version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: new Date() }).where(eq(dispatchDeliveryTasks.id, task.id));
}

/* ----- the dispatcher's side of a moved location ----- */

export async function getLocationUpdate(db: Db, organizationId: string, id: number) {
  const [row] = await db
    .select({ update: dispatchLocationUpdates, branchId: dispatchDeliveryTasks.branchId })
    .from(dispatchLocationUpdates)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchLocationUpdates.deliveryTaskId))
    .where(and(eq(dispatchLocationUpdates.id, id), eq(dispatchLocationUpdates.organizationId, organizationId)));
  if (!row) throw fail(404, "Location change not found");
  return row;
}

/** Location changes waiting for a decision at a branch, oldest first. */
export async function pendingLocationUpdates(db: Db, organizationId: string, branchId: string) {
  const rows = await db
    .select({ update: dispatchLocationUpdates })
    .from(dispatchLocationUpdates)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchLocationUpdates.deliveryTaskId))
    .where(and(eq(dispatchLocationUpdates.organizationId, organizationId), eq(dispatchDeliveryTasks.branchId, branchId), eq(dispatchLocationUpdates.state, "pending")))
    .orderBy(asc(dispatchLocationUpdates.createdAt));
  return rows.map((r) => r.update);
}

/**
 * Approves (the task is delivered to the new point from now on) or rejects a waiting change. A
 * finished order's change can only be rejected.
 */
export async function decideLocationUpdate(db: Db, organizationId: string, id: number, approve: boolean, by: string, reason?: string) {
  return db.transaction(async (tx) => {
    const [u] = await tx.select().from(dispatchLocationUpdates).where(and(eq(dispatchLocationUpdates.id, id), eq(dispatchLocationUpdates.organizationId, organizationId))).for("update");
    if (!u) throw fail(404, "Location change not found");
    if (u.state !== "pending") throw fail(409, `This location change is already ${u.state}`);
    const [task] = await tx.select().from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.id, u.deliveryTaskId));
    if (approve && isTerminal(DELIVERY, task!.deliveryState)) throw fail(409, `The order is already ${task!.deliveryState}`);
    const now = new Date();
    const [after] = await tx.update(dispatchLocationUpdates).set({ state: approve ? "approved" : "rejected", decidedBy: by, decidedAt: now, reason: reason ?? null }).where(eq(dispatchLocationUpdates.id, id)).returning();
    if (approve) await tx.update(dispatchDeliveryTasks).set({ dropoffLat: u.lat, dropoffLng: u.lng, travelSeconds: null, travelSource: null, version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: now }).where(eq(dispatchDeliveryTasks.id, u.deliveryTaskId));
    return after!;
  });
}
