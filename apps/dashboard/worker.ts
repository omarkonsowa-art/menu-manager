/** Sends /api/* to the API Worker; wrangler.toml serves everything else straight from dist/. */
interface Env {
  API: Fetcher;
  ASSETS: Fetcher;
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return new URL(request.url).pathname.startsWith("/api/") ? env.API.fetch(request) : env.ASSETS.fetch(request);
  },
};
