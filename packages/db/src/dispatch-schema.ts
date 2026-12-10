import { bigint, boolean, doublePrecision, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { branches, coreOrders, coreStaff, organizations } from "./schema";

/*
 * Crumb Dispatch's tables. They live in this file, apart from schema.ts, because Dispatch keeps its
 * own migration sequence in packages/db/migrations-dispatch (npm run db:generate:dispatch), so the
 * Dispatch project and the Menu/Core projects can add migrations at the same time without
 * renumbering each other's. See docs/deploy/database.md. Dispatch may reference Core tables;
 * Core and Menu tables never reference these.
 */

const id = () => text("id").primaryKey();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

/*
 * Crumb Dispatch (vault: specs/Crumb Dispatch PRD, phase 1). Its own Postgres schema, written only
 * by Dispatch code. Orders, customers, branches and staff come from Core; Dispatch keeps the delivery
 * side: drivers, shifts, GPS, delivery tasks, runs, stops and assignments. Each state machine is in
 * @crumb/dispatch, and every state lives in its own column (PRD section 74).
 */
export const dispatch = pgSchema("dispatch");

/** A staff member who drives. Settings per driver from PRD section 59. */
export const dispatchDrivers = dispatch.table(
  "drivers",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    staffId: text("staff_id").notNull().references(() => coreStaff.id, { onDelete: "cascade" }),
    homeBranchId: text("home_branch_id").notNull().references(() => branches.id),
    /** How much one trip can carry, in capacity units (an ordinary order is 1). */
    capacityUnits: integer("capacity_units").notNull().default(4),
    /** Most cash the driver may carry, in minor units. Null means no limit set. */
    codLimit: integer("cod_limit"),
    vehicle: text("vehicle", { enum: ["motorbike", "car", "bicycle", "on_foot"] }).notNull().default("motorbike"),
    employment: text("employment", { enum: ["employee", "freelancer"] }).notNull().default("employee"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("drivers_staff").on(t.staffId), index("drivers_org").on(t.organizationId)],
);

/** Branches a driver may pick up from, besides the home branch. */
export const dispatchDriverBranches = dispatch.table(
  "driver_branches",
  {
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.driverId, t.branchId] })],
);

/** A driver's working period. One open shift per driver at a time. */
export const dispatchShifts = dispatch.table(
  "shifts",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
    branchId: text("branch_id").notNull().references(() => branches.id),
    state: text("state", { enum: ["on_shift", "on_break", "ended"] }).notNull().default("on_shift"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("shifts_one_open").on(t.driverId).where(sql`${t.state} <> 'ended'`), index("shifts_org_time").on(t.organizationId, t.startedAt)],
);

/** GPS points, recorded only during an open shift (PRD section 81). Raw points are kept for a limited time. */
export const dispatchDriverLocations = dispatch.table(
  "driver_locations",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
    shiftId: text("shift_id").notNull().references(() => dispatchShifts.id, { onDelete: "cascade" }),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    accuracyM: doublePrecision("accuracy_m"),
    heading: doublePrecision("heading"),
    speedKmh: doublePrecision("speed_kmh"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("driver_locations_driver_time").on(t.driverId, t.recordedAt), index("driver_locations_time").on(t.recordedAt)],
);

/** Delivery instructions a customer gives on the tracking page. */
export interface DeliveryInstructions {
  floor?: string;
  apartment?: string;
  landmark?: string;
  callOnArrival?: boolean;
}

/** The delivery side of one Core order. Kitchen and delivery state are separate columns; version guards concurrent dispatchers. */
export const dispatchDeliveryTasks = dispatch.table(
  "delivery_tasks",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    orderId: text("order_id").notNull().references(() => coreOrders.id, { onDelete: "cascade" }),
    deliveryState: text("delivery_state", { enum: ["planning", "assigned", "at_pickup", "picked_up", "at_customer", "delivered", "failed", "cancelled"] }).notNull().default("planning"),
    kitchenState: text("kitchen_state", { enum: ["queued", "preparing", "ready", "handed_off", "cancelled"] }).notNull().default("queued"),
    predictedReadyAt: timestamp("predicted_ready_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    /** SLA times snapshotted when the task was created (PRD section 13); null on tasks from before SLAs. */
    slaTargetAt: timestamp("sla_target_at", { withTimezone: true }),
    slaWarningAt: timestamp("sla_warning_at", { withTimezone: true }),
    slaCriticalAt: timestamp("sla_critical_at", { withTimezone: true }),
    pickedUpAt: timestamp("picked_up_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    /**
     * Branch-to-customer travel time, looked up once per order (the maps "snapshot") and used for
     * the predicted delivery until pickup. Null until looked up, or while either point is unknown.
     */
    travelSeconds: integer("travel_seconds"),
    travelSource: text("travel_source", { enum: ["traffic", "road", "estimate"] }),
    /** Cash to collect at the door, in minor units (0 when prepaid). */
    codAmount: integer("cod_amount").notNull().default(0),
    /**
     * The drop-off point after a customer's correction (Customer PRD sections 23 to 26), used instead
     * of the Core address's point. Null while the address's own point stands.
     */
    dropoffLat: doublePrecision("dropoff_lat"),
    dropoffLng: doublePrecision("dropoff_lng"),
    /** What the customer added for the driver before pickup (section 22). */
    instructions: jsonb("instructions").$type<DeliveryInstructions>(),
    /** When the customer answered "I'm coming" to a driver who couldn't reach them (section 33). */
    customerComingAt: timestamp("customer_coming_at", { withTimezone: true }),
    /**
     * Delivery PIN (Customer PRD sections 28, 29 and 80): four digits the customer gives the driver,
     * set at pickup by the branch's rule or earlier by a dispatcher. Null when the order needs none.
     * A dispatcher can waive it (the fallback when the customer can't find it).
     */
    deliveryPin: text("delivery_pin"),
    pinAttempts: integer("pin_attempts").notNull().default(0),
    pinVerifiedAt: timestamp("pin_verified_at", { withTimezone: true }),
    pinWaivedAt: timestamp("pin_waived_at", { withTimezone: true }),
    capacityUnits: integer("capacity_units").notNull().default(1),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("delivery_tasks_order").on(t.orderId), index("delivery_tasks_branch_state").on(t.branchId, t.deliveryState)],
);

/** One driver's trip. Tasks belong to runs and runs belong to drivers (PRD section 73); a batch is a run with several tasks. */
export const dispatchRuns = dispatch.table(
  "runs",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id),
    state: text("state", { enum: ["draft", "locked", "active", "completed", "cancelled"] }).notNull().default("draft"),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("runs_driver_state").on(t.driverId, t.state), index("runs_org_time").on(t.organizationId, t.createdAt)],
);

/** A run's stops in order: a pickup at a branch, or a drop-off of one delivery task. */
export const dispatchStops = dispatch.table(
  "stops",
  {
    id: id(),
    runId: text("run_id").notNull().references(() => dispatchRuns.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    kind: text("kind", { enum: ["pickup", "dropoff"] }).notNull(),
    branchId: text("branch_id").references(() => branches.id),
    deliveryTaskId: text("delivery_task_id").references(() => dispatchDeliveryTasks.id, { onDelete: "cascade" }),
    arrivedAt: timestamp("arrived_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("stops_run").on(t.runId, t.sequence)],
);

/**
 * Which run a task is on and how committed that is (PRD section 28). A task has at most one live
 * (soft, locked or active) assignment; the unique index makes two dispatchers' clashing assignments fail.
 */
export const dispatchAssignments = dispatch.table(
  "assignments",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    deliveryTaskId: text("delivery_task_id").notNull().references(() => dispatchDeliveryTasks.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull().references(() => dispatchRuns.id, { onDelete: "cascade" }),
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id),
    state: text("state", { enum: ["proposed", "soft", "locked", "active", "completed", "rejected", "superseded", "cancelled"] }).notNull(),
    createdBy: text("created_by").notNull(),
    reason: text("reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("assignments_one_live").on(t.deliveryTaskId).where(sql`${t.state} in ('soft', 'locked', 'active')`),
    index("assignments_run").on(t.runId),
  ],
);

/** One stop in a saved route, as it stood when that route version was saved. */
export interface RouteStop {
  stopId: string;
  kind: "pickup" | "dropoff";
  branchId: string | null;
  deliveryTaskId: string | null;
}

/**
 * Every shape a run's route has had (PRD section 73: routes are versioned, not overwritten).
 * Version 1 is the planned route; each add, removal, move or reorder saves the next one.
 */
export const dispatchRouteVersions = dispatch.table(
  "route_versions",
  {
    runId: text("run_id").notNull().references(() => dispatchRuns.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    stops: jsonb("stops").$type<RouteStop[]>().notNull(),
    /** What changed, e.g. "planned", "added order", "reordered". */
    change: text("change").notNull(),
    reason: text("reason"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.version] })],
);

/**
 * A shared fleet (PRD section 44): branches that may use each other's eligible drivers. Each
 * driver's home branch stays theirs; sharing can be switched off without losing the setup.
 */
export const dispatchFleetPools = dispatch.table(
  "fleet_pools",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    name: text("name").notNull(),
    sharingEnabled: boolean("sharing_enabled").notNull().default(true),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("fleet_pools_org").on(t.organizationId)],
);

export const dispatchFleetPoolBranches = dispatch.table(
  "fleet_pool_branches",
  {
    poolId: text("pool_id").notNull().references(() => dispatchFleetPools.id, { onDelete: "cascade" }),
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.poolId, t.branchId] }), index("fleet_pool_branches_branch").on(t.branchId)],
);

/** Drivers a pool may share. Their home branch must be one of the pool's branches. */
export const dispatchFleetPoolDrivers = dispatch.table(
  "fleet_pool_drivers",
  {
    poolId: text("pool_id").notNull().references(() => dispatchFleetPools.id, { onDelete: "cascade" }),
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.poolId, t.driverId] }), index("fleet_pool_drivers_driver").on(t.driverId)],
);

/**
 * The cash-on-delivery ledger (PRD sections 52 and 53): one line per cash movement on a shift,
 * never changed afterwards. Collected lines are written when a COD order is delivered.
 */
export const dispatchCodEntries = dispatch.table(
  "cod_entries",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
    shiftId: text("shift_id").notNull().references(() => dispatchShifts.id, { onDelete: "cascade" }),
    deliveryTaskId: text("delivery_task_id").references(() => dispatchDeliveryTasks.id, { onDelete: "set null" }),
    kind: text("kind", { enum: ["collected", "returned", "deposited"] }).notNull(),
    /** Minor units, always positive; the kind says which way the cash moved. */
    amount: integer("amount").notNull(),
    reason: text("reason"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("cod_entries_shift").on(t.shiftId), index("cod_entries_driver").on(t.driverId, t.createdAt)],
);

/**
 * A shift's cash count at close (PRD section 53). A difference leaves it as a discrepancy until
 * someone with dispatch.cod.close approves it; the shift can't end before it's balanced or approved.
 */
export const dispatchCodReconciliations = dispatch.table("cod_reconciliations", {
  shiftId: text("shift_id")
    .primaryKey()
    .references(() => dispatchShifts.id, { onDelete: "cascade" }),
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  driverId: text("driver_id").notNull().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
  collected: integer("collected").notNull(),
  returned: integer("returned").notNull(),
  deposited: integer("deposited").notNull(),
  expected: integer("expected").notNull(),
  submitted: integer("submitted").notNull(),
  difference: integer("difference").notNull(),
  state: text("state", { enum: ["balanced", "discrepancy", "approved"] }).notNull(),
  notes: text("notes"),
  recordedBy: text("recorded_by").notNull(),
  approvedBy: text("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  version: integer("version").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * A delivery exception (PRD section 34): category, alert level, what it affects, the recommended
 * action and how it was resolved. Each step is also written to the audit log as its history.
 */
export const dispatchExceptions = dispatch.table(
  "exceptions",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    category: text("category").notNull(),
    severity: text("severity", { enum: ["information", "warning", "action_required", "critical"] }).notNull(),
    state: text("state", { enum: ["open", "acknowledged", "resolved"] }).notNull().default("open"),
    deliveryTaskId: text("delivery_task_id").references(() => dispatchDeliveryTasks.id, { onDelete: "set null" }),
    runId: text("run_id").references(() => dispatchRuns.id, { onDelete: "set null" }),
    driverId: text("driver_id").references(() => dispatchDrivers.id, { onDelete: "set null" }),
    details: text("details"),
    recommendedAction: text("recommended_action").notNull(),
    resolution: text("resolution"),
    resolutionNote: text("resolution_note"),
    openedBy: text("opened_by").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    acknowledgedBy: text("acknowledged_by"),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    resolvedBy: text("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (t) => [index("exceptions_branch_state").on(t.branchId, t.state, t.openedAt), index("exceptions_task").on(t.deliveryTaskId)],
);

/**
 * How a driver signs in to the driver app: their phone number and a 6-digit PIN a manager issues
 * (drivers have no dashboard login). Only the PIN's hash is kept. Wrong PINs pause sign-in for a while.
 */
export const dispatchDriverLogins = dispatch.table(
  "driver_logins",
  {
    driverId: text("driver_id").primaryKey().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    /** Digits only, e.g. 01001234567. One driver per phone number across Crumb, so sign-in needs no organization code. */
    phone: text("phone").notNull(),
    pinHash: text("pin_hash").notNull(),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    pinSetAt: timestamp("pin_set_at", { withTimezone: true }).notNull().defaultNow(),
    pinSetBy: text("pin_set_by").notNull(),
  },
  (t) => [uniqueIndex("driver_logins_phone").on(t.phone)],
);

/** A signed-in driver app. Only the token's SHA-256 is stored. A new PIN or deactivating the driver ends them all. */
export const dispatchDriverSessions = dispatch.table(
  "driver_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** The phone's browser, so a manager can tell devices apart. */
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("driver_sessions_driver").on(t.driverId)],
);

/**
 * A customer's tracking link (Customer PRD sections 5 and 59): a random token in the URL, of which
 * only the SHA-256 is kept. A task may have several (a link resent on another channel); revoking
 * ends them all. Opens are counted for the tracking analytics (section 62).
 */
export const dispatchTrackingLinks = dispatch.table(
  "tracking_links",
  {
    tokenHash: text("token_hash").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    deliveryTaskId: text("delivery_task_id").notNull().references(() => dispatchDeliveryTasks.id, { onDelete: "cascade" }),
    /** Hard end; the link also stops working dispatch.track_days after the order ends. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    opens: integer("opens").notNull().default(0),
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("tracking_links_task").on(t.deliveryTaskId)],
);

/**
 * Where to tell a customer their order moved: the guest app's push address (Expo) and, on iOS, the
 * order's Live Activity (APNs). Registered with the tracking token, so no account is needed. Only
 * a change of the customer-facing status is sent; last_status keeps the one sent last.
 */
export const dispatchCustomerPush = dispatch.table(
  "customer_push",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    deliveryTaskId: text("delivery_task_id").notNull().references(() => dispatchDeliveryTasks.id, { onDelete: "cascade" }),
    /** expo: an ExponentPushToken; live_activity: an APNs Live Activity push token (hex). */
    kind: text("kind").$type<"expo" | "live_activity">().notNull(),
    platform: text("platform").$type<"ios" | "android">().notNull(),
    token: text("token").notNull(),
    lang: text("lang").$type<"ar" | "en">().notNull().default("ar"),
    lastStatus: text("last_status"),
    /** Set once the push service says the address is gone; nothing more is sent to it. */
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("customer_push_task_token").on(t.deliveryTaskId, t.kind, t.token)],
);

/**
 * Every drop-off point a customer sent from the tracking page (Customer PRD sections 24 to 26). A
 * small move applies at once; a bigger one waits for a dispatcher, who approves or rejects it. A
 * newer pending one replaces the older. Kept as the history of the change.
 */
export const dispatchLocationUpdates = dispatch.table(
  "location_updates",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    deliveryTaskId: text("delivery_task_id").notNull().references(() => dispatchDeliveryTasks.id, { onDelete: "cascade" }),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    accuracyM: doublePrecision("accuracy_m"),
    /** How far it is from the point in use when sent; null when there was none. */
    metersMoved: doublePrecision("meters_moved"),
    state: text("state", { enum: ["applied", "pending", "approved", "rejected", "replaced"] }).notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [index("location_updates_task").on(t.deliveryTaskId, t.createdAt)],
);

/**
 * The customer's answer to "How was your order?" on the tracking page (Customer PRD sections 47 to
 * 51), one per order. Handed to Crumb Care as a FEEDBACK_SUBMITTED event with the delivery's
 * context; Care opens cases from the negative ones once it exists.
 */
export const dispatchFeedback = dispatch.table(
  "feedback",
  {
    deliveryTaskId: text("delivery_task_id")
      .primaryKey()
      .references(() => dispatchDeliveryTasks.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    rating: text("rating", { enum: ["great", "okay", "not_good"] }).notNull(),
    reasons: jsonb("reasons").$type<string[]>().notNull().default([]),
    comment: text("comment"),
    createdAt: createdAt(),
  },
  (t) => [index("feedback_branch").on(t.branchId, t.createdAt)],
);

/**
 * Driver app steps by their operation id (Driver App PRD sections 72 to 76). The phone gives each
 * step an id when the driver taps, and sends it again until it gets an answer, perhaps much later
 * after being offline. The first answer is kept, so a step sent twice happens once.
 */
export const dispatchDriverOperations = dispatch.table(
  "driver_operations",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    driverId: text("driver_id").notNull().references(() => dispatchDrivers.id, { onDelete: "cascade" }),
    opId: text("op_id").notNull(),
    deliveryTaskId: text("delivery_task_id").references(() => dispatchDeliveryTasks.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    /** When the driver tapped, by the phone's clock; `receivedAt` is when it reached Crumb. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    /** The answer the app got: its HTTP status and body. */
    status: integer("status").notNull(),
    response: jsonb("response").$type<Record<string, unknown>>().notNull(),
  },
  (t) => [uniqueIndex("driver_operations_op").on(t.driverId, t.opId), index("driver_operations_time").on(t.receivedAt)],
);

/**
 * Made-up orders, drivers and their staff and customers from staging's test mode
 * (apps/api/src/dispatch-test-data.ts), so they can be cleared again without touching real data.
 * Only the staging API can write here: production never turns test mode on.
 */
export const dispatchTestRecords = dispatch.table(
  "test_records",
  {
    kind: text("kind", { enum: ["order", "customer", "staff", "driver"] }).notNull(),
    entityId: text("entity_id").notNull(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.entityId] }), index("test_records_branch").on(t.branchId, t.kind)],
);

/**
 * Where a branch delivers, the delivery fee there and the smallest order it takes (Mabroom plan,
 * Milestone 2). A circle around the branch's pin (radius_m) or a polygon drawn on the map
 * ([{lat,lng}...]). Rules for which zone applies are in @crumb/dispatch zones.ts. Money in minor units.
 */
export const dispatchDeliveryZones = dispatch.table(
  "delivery_zones",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
    nameEn: text("name_en").notNull(),
    nameAr: text("name_ar").notNull(),
    kind: text("kind", { enum: ["radius", "polygon"] }).notNull(),
    radiusM: integer("radius_m"),
    polygon: jsonb("polygon").$type<{ lat: number; lng: number }[]>(),
    deliveryFee: integer("delivery_fee").notNull(),
    minOrder: integer("min_order").notNull().default(0),
    /** Subtotal from which delivery is free; null means never free. */
    freeOver: integer("free_over"),
    /** Lower is tried first when zones overlap. */
    sort: integer("sort").notNull().default(0),
    active: boolean("active").notNull().default(true),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("delivery_zones_branch").on(t.branchId, t.sort)],
);
