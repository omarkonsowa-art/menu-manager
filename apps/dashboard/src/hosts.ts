/**
 * Crumb Dispatch's Dispatcher Console has its own address beside the dashboard: dispatch.crumblabs.app
 * beside admin.crumblabs.app, dispatch-test beside admin-test. Both hosts serve this same app; on a
 * dispatch host it shows only the console, while users, staff and permissions stay on the dashboard.
 * Sign-in cookies belong to one host, so people sign in on each with the same account.
 */
const DISPATCH = /^dispatch(-test)?\./;
const ADMIN = /^admin(-test)?\./;

/** Whether this page is the Dispatcher Console's own address. dispatch.localhost works for local runs. */
export function isDispatchHost(host = window.location.hostname): boolean {
  return DISPATCH.test(host);
}

/** The console's address for a dashboard host, or null where it has none (local runs, workers.dev). */
export function dispatchUrl(path: string, location: Pick<Location, "protocol" | "host"> = window.location): string | null {
  const m = location.host.match(ADMIN);
  return m ? `${location.protocol}//dispatch${m[1] ?? ""}.${location.host.slice(m[0].length)}${path}` : null;
}

/** The dashboard's address from the console; dispatch.localhost goes back to plain localhost. */
export function adminUrl(path: string, location: Pick<Location, "protocol" | "host"> = window.location): string {
  const m = location.host.match(DISPATCH);
  const rest = m ? location.host.slice(m[0].length) : location.host;
  const host = !m || rest.startsWith("localhost") ? rest : `admin${m[1] ?? ""}.${rest}`;
  return `${location.protocol}//${host}${path}`;
}
