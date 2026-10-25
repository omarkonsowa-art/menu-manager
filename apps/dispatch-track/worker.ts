/**
 * Sends /api/track/* to the API Worker; wrangler.toml serves everything else straight from dist/.
 * Nothing else of the API is reachable through the tracking address.
 */
interface Env {
  API: Fetcher;
  ASSETS: Fetcher;
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/track/")) return env.API.fetch(request);
    if (pathname.startsWith("/api/")) return Promise.resolve(Response.json({ error: "Not found" }, { status: 404 }));
    return env.ASSETS.fetch(request);
  },
};
