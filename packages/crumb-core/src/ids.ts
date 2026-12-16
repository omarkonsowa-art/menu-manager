/**
 * Crumb ids: a readable prefix, an underscore and 16 random characters (e.g. prd_k3m9x2...).
 * Every module uses the same format, so an id says what it points to wherever it shows up
 * (events, logs, another module's tables). The menu API already makes ids this way (apps/api/src/ids.ts).
 */
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

/** Prefix per entity. Ids in use today keep their prefix; new Core and module entities add theirs here. */
export const ID_PREFIXES = {
  // Core: tenant tree and people
  organization: "org",
  group: "ogr",
  brand: "brd",
  branch: "brn",
  location: "loc",
  user: "usr",
  staff: "stf",
  role: "rol",
  grant: "gnt",
  // Core: catalog (owned with Crumb Menu)
  item: "prd",
  optionGroup: "grp",
  option: "opt",
  category: "cat",
  // Core: commerce
  customer: "cus",
  address: "adr",
  order: "ord",
  orderItem: "oit",
  payment: "pay",
  // Core: platform
  event: "evt",
  setting: "set",
  audit: "aud",
  notification: "ntf",
  // Crumb Dispatch
  deliveryTask: "dtk",
  run: "run",
  stop: "stp",
  driver: "drv",
  shift: "shf",
  vehicle: "veh",
  fleetPool: "flt",
  deliveryZone: "dzn",
  assignment: "asg",
  // Crumb Loyalty
  loyaltyEntry: "lpe",
  loyaltyReward: "lrw",
  loyaltyRedemption: "lrd",
  loyaltyAchievement: "lac",
  loyaltyMemberAchievement: "lma",
  loyaltyChallenge: "lch",
  loyaltyMemberChallenge: "lmc",
  loyaltyNotice: "lno",
  loyaltyExperiment: "lex",
  loyaltyProgram: "lpg",
  loyaltyStamp: "lst",
} as const;

export type EntityKind = keyof typeof ID_PREFIXES;
export type IdPrefix = (typeof ID_PREFIXES)[EntityKind];

export function newId(kind: EntityKind, length = 16): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return `${ID_PREFIXES[kind]}_${out}`;
}

const BY_PREFIX = new Map<string, EntityKind>(Object.entries(ID_PREFIXES).map(([k, p]) => [p, k as EntityKind]));

/** Which kind of entity an id names, or null when the prefix isn't a known one. */
export function kindOf(id: string): EntityKind | null {
  const at = id.indexOf("_");
  return at > 0 ? (BY_PREFIX.get(id.slice(0, at)) ?? null) : null;
}

export const isIdOf = (kind: EntityKind, id: unknown): id is string =>
  typeof id === "string" && id.startsWith(`${ID_PREFIXES[kind]}_`) && id.length > ID_PREFIXES[kind].length + 1;
