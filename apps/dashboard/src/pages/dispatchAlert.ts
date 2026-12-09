import type { DispatchTask } from "./dispatchModel";

/**
 * New-order alert for the Dispatcher Console. Online guest orders (crumb_online) arrive with nobody
 * on the phone, so the console has to make itself heard: a chime, a banner that stays until someone
 * acknowledges it, the tab title while the tab is hidden, and a desktop notification when allowed.
 */

/**
 * Which tasks arrived since the console last looked. `seen` is null on the first load of a branch:
 * everything already there is taken as known, so opening the console or switching branch never rings.
 */
export function newArrivals(seen: ReadonlySet<string> | null, tasks: DispatchTask[]): { seen: Set<string>; fresh: DispatchTask[] } {
  const ids = new Set(tasks.map((x) => x.task.id));
  if (!seen) return { seen: ids, fresh: [] };
  const fresh = tasks.filter((x) => !seen.has(x.task.id));
  // Remember finished orders too: one that drops off and comes back (a reload in between) isn't new.
  return { seen: new Set([...seen, ...ids]), fresh };
}

/**
 * The tasks to watch for a branch: none while the screen still holds the last branch's load, so the
 * old branch's orders never become the new branch's baseline (every order there would ring as new).
 */
export const tasksToWatch = <T>(branchId: string, data: { branchId: string; tasks: T[] } | null | undefined): T[] | undefined => (data && data.branchId === branchId ? data.tasks : undefined);

/** The alert's words for one order, as an English phrase for t() and its order number. */
export function alertPhrase(x: DispatchTask): { phrase: "New online order {ref}" | "New phone order {ref}" | "New WhatsApp order {ref}" | "New order {ref}"; ref: string } {
  const ref = x.order.externalRef ?? x.order.id.slice(-6);
  const source = x.order.source;
  const phrase = source === "crumb_online" ? "New online order {ref}" : source === "phone" ? "New phone order {ref}" : source === "whatsapp" ? "New WhatsApp order {ref}" : "New order {ref}";
  return { phrase, ref };
}

/** The tab title while orders wait to be seen in a hidden tab: "(2) New orders · Dispatch". */
export const alertTitle = (base: string, count: number, label: string) => (count > 0 ? `(${count}) ${label} · ${base}` : base);

const MUTE = "dispatch-alert-muted";

export function rememberedMute(): boolean {
  try {
    return localStorage.getItem(MUTE) === "1";
  } catch {
    return false;
  }
}

export function rememberMute(muted: boolean) {
  try {
    localStorage.setItem(MUTE, muted ? "1" : "0");
  } catch {
    /* private mode: nothing to remember */
  }
}

/**
 * A two-note chime made with the Web Audio API, so there's no sound file to load. Browsers keep audio
 * locked until the person clicks or types on the page; `locked` says so, and unlock() retries.
 */
export function createChime() {
  let ctx: AudioContext | null = null;
  const context = () => {
    if (ctx) return ctx;
    const Ctor = typeof window !== "undefined" ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) : undefined;
    ctx = Ctor ? new Ctor() : null;
    return ctx;
  };
  return {
    get supported() {
      return !!context();
    },
    get locked() {
      const c = context();
      return !!c && c.state !== "running";
    },
    async unlock() {
      const c = context();
      if (c && c.state !== "running") await c.resume().catch(() => undefined);
      return !!c && c.state === "running";
    },
    play() {
      const c = context();
      if (!c || c.state !== "running") return false;
      const start = c.currentTime;
      for (const [i, freq] of [880, 1320].entries()) {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const at = start + i * 0.18;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
        osc.connect(gain).connect(c.destination);
        osc.start(at);
        osc.stop(at + 0.5);
      }
      return true;
    },
  };
}
