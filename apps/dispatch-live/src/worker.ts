import type { LiveTopic } from "./topic";

export { LiveTopic } from "./topic";

export interface Env {
  TOPICS: DurableObjectNamespace<LiveTopic>;
}

/**
 * Who listens to a topic: `branch:<id>` the dispatchers of a branch, `driver:<id>` one driver's app,
 * `track:<id>` one customer's tracking page. The API decides who may connect to which.
 */
export const TOPIC = /^(branch|driver|track):[A-Za-z0-9_-]{1,64}$/;

/**
 * Reached only through the API Worker's service binding:
 *   GET  /topics/<topic>/connect[?since=<seq>]  WebSocket upgrade
 *   POST /topics/<topic>/publish  { messages: [{ type, ephemeral?, ... }] }
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const m = new URL(request.url).pathname.match(/^\/topics\/([^/]+)\/(connect|publish)$/);
    if (!m) return Response.json({ error: "Not found" }, { status: 404 });
    const topic = decodeURIComponent(m[1]!);
    if (!TOPIC.test(topic)) return Response.json({ error: "Unknown topic" }, { status: 400 });
    return env.TOPICS.get(env.TOPICS.idFromName(topic)).fetch(request);
  },
};
