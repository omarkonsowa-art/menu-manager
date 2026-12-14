/**
 * What the Incoming orders screen sees of the tablet app: window.crumbBranch, the same as on Crumb
 * Branch for Windows (apps/branch-desktop/preload.cjs). The page posts a print job to the app; the app
 * checks it, sends the bytes to the printer and answers. No React Native here, so it's tested on its own
 * (tests/branch-app-bridge.test.ts).
 */

/** What the device prints on by itself: SUNMI handhelds have a receipt printer built in. */
export interface BuiltInPrinter {
  /** Paper width in mm. */
  paper: 58 | 80;
}

/**
 * Runs in the page before it loads. Plain ES5: it must run even in an old WebView, to tell the app
 * which version it is (the dashboard needs a recent one).
 */
export const bridgeJs = (builtIn: BuiltInPrinter | null) => `(function () {
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({ type: "hello", ua: navigator.userAgent }));
  if (window.crumbBranch) return;
  var next = 0, waiting = {};
  window.__crumbBranchReply = function (id, error) {
    var w = waiting[id];
    if (!w) return;
    delete waiting[id];
    if (error) w.reject(new Error(error)); else w.resolve();
  };
  window.crumbBranch = {
    version: 1,
    platform: "android",
    builtIn: ${JSON.stringify(builtIn)},
    print: function (job) {
      return new Promise(function (resolve, reject) {
        var id = ++next;
        waiting[id] = { resolve: resolve, reject: reject };
        window.ReactNativeWebView.postMessage(JSON.stringify({ id: id, type: "print", job: job }));
      });
    }
  };
})();
true;`;

/** The answer to a job, run in the page. */
export const replyJs = (id: number, error: string | null) => `window.__crumbBranchReply(${JSON.stringify(id)}, ${JSON.stringify(error)}); true;`;

/** Pages that stay in the app and may print: the dashboard and the console, live or staging. */
const OWN = /^(admin|dispatch)(-test)?\.crumblabs\.app$/;
export function isOwn(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && OWN.test(u.hostname);
  } catch {
    return false;
  }
}

/** Same rules as apps/branch-desktop/printer.cjs: printers on the branch's own network, ports 9100-9109. */
export function allowedHost(host: unknown): host is string {
  if (typeof host !== "string" || host.length > 253) return false;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/i.test(host)) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const MAX_BYTES = 2 * 1024 * 1024;

export type PrintRequest = { id: number; bytes: Uint8Array } & ({ to: "network"; host: string; port: number } | { to: "builtin" });

/** The Chrome version of the WebView, from its user agent; 0 when it can't tell. */
export function chromeVersion(ua: unknown): number {
  const m = typeof ua === "string" ? ua.match(/Chrome\/(\d+)\./) : null;
  return m ? Number(m[1]) : 0;
}

/** The oldest WebView the dashboard runs in (its build targets browsers from early 2023 on). */
export const MIN_CHROME = 111;

/** The page's first message: which WebView it runs in. Null for any other message. */
export function readHello(raw: string): { chrome: number } | null {
  try {
    const msg = JSON.parse(raw) as { type?: unknown; ua?: unknown };
    return msg && msg.type === "hello" ? { chrome: chromeVersion(msg.ua) } : null;
  } catch {
    return null;
  }
}

/** Reads a message from the page. Throws with a message staff can act on; `id` is kept for the answer. */
export function readPrint(raw: string): PrintRequest {
  let msg: { id?: unknown; type?: unknown; job?: { target?: unknown; host?: unknown; port?: unknown; data?: unknown } };
  try {
    msg = JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Unreadable print job"), { id: null });
  }
  const id = typeof msg.id === "number" ? msg.id : null;
  const bad = (message: string) => Object.assign(new Error(message), { id });
  if (id === null || msg.type !== "print" || !msg.job || typeof msg.job !== "object") throw bad("Send a print job");
  const builtin = msg.job.target === "builtin";
  const port = msg.job.port === undefined ? 9100 : msg.job.port;
  if (!builtin && !allowedHost(msg.job.host)) throw bad("The printer must be on this branch's network (an address like 192.168.1.50)");
  if (!builtin && (typeof port !== "number" || !Number.isInteger(port) || port < 9100 || port > 9109)) throw bad("The printer port must be 9100 to 9109");
  if (typeof msg.job.data !== "string" || !msg.job.data) throw bad("The print job is empty");
  const bin = atob(msg.job.data);
  if (!bin.length || bin.length > MAX_BYTES) throw bad("The print job is empty or too large");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return builtin ? { id, to: "builtin", bytes } : { id, to: "network", host: msg.job.host as string, port: port as number, bytes };
}
