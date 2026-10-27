/** The driver app's calls to /api/driver/*. The sign-in cookie rides along on its own (same origin). */

export interface Branch {
  id: string;
  nameEn: string;
  nameAr: string;
}

export interface Home {
  driver: { id: string; name: string; vehicle: string; homeBranchId: string };
  /** Home branch first. */
  branches: Branch[];
  shift: { id: string; state: "on_shift" | "on_break"; branchId: string; startedAt: string } | null;
}

/** One GPS fix. `recordedAt` is when the phone took it, not when it was sent. */
export interface LocationPoint {
  lat: number;
  lng: number;
  accuracyM: number | null;
  heading: number | null;
  speedKmh: number | null;
  recordedAt: string;
}

export type ShiftAction = "START_BREAK" | "END_BREAK" | "END_SHIFT";

/** A refused call. The app words it from the status, in the driver's language. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/driver${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "offline");
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? res.statusText);
  return json;
}

export const api = {
  signIn: (phone: string, pin: string) => call<{ ok: true }>("POST", "/auth/login", { phone, pin }),
  signOut: () => call<{ ok: true }>("POST", "/auth/logout"),
  me: () => call<Home>("GET", "/me"),
  startShift: (branchId: string) => call<Home>("POST", "/shift", { branchId }),
  shiftAction: (action: ShiftAction) => call<Home>("POST", "/shift/actions", { action }),
  sendLocations: (points: LocationPoint[]) => call<{ recorded: number }>("POST", "/locations", { points }),
};
