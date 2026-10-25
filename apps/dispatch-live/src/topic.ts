import { DurableObject } from "cloudflare:workers";

/** How many recent messages a topic keeps for a socket that reconnects (`?since=`). */
export const KEEP = 200;
/** Most messages one publish may carry. */
export const MAX_PER_PUBLISH = 100;
/**
 * A socket is closed after this long (code 4001) so the client reconnects through the API, which
 * checks again that the person may still listen. Revoked access stops reaching them within an hour.
 */
export const MAX_SOCKET_AGE_MS = 60 * 60 * 1000;
/** A topic with no message for this long, and nobody listening, forgets its messages. */
export const IDLE_MS = 2 * 24 * 60 * 60 * 1000;

/** What the API publishes. Ephemeral ones (GPS) go to whoever listens now and are never replayed. */
export interface LiveMessage {
  type: string;
  ephemeral?: boolean;
  [key: string]: unknown;
}

/**
 * Sent to listeners: the message with `seq` (absent on ephemeral ones) and `at`. On connect a
 * socket first gets `{ type: "hello", seq }`, then the messages it missed after `?since=`, or
 * `{ type: "reset", seq }` when they're no longer kept and it should load the state afresh.
 */
type Outgoing = LiveMessage & { seq?: number; at: string };

interface Attachment {
  connectedAt: number;
}

/** One topic (`branch:<id>`, `driver:<id>` or `track:<id>`): its listeners and its last KEEP messages. */
export class LiveTopic extends DurableObject<Record<string, never>> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Record<string, never>) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.createTable();
    // Keep-alives are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private createTable() {
    this.sql.exec("CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, body TEXT NOT NULL)");
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/connect")) return this.listen(request, url);
    if (url.pathname.endsWith("/publish") && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { messages?: unknown } | null;
      const messages = Array.isArray(body?.messages) ? body.messages : null;
      if (!messages?.length || messages.length > MAX_PER_PUBLISH || !messages.every((m) => !!m && typeof m === "object" && typeof (m as LiveMessage).type === "string")) {
        return Response.json({ error: `Send 1 to ${MAX_PER_PUBLISH} messages, each with a type` }, { status: 400 });
      }
      return Response.json(await this.publish(messages as LiveMessage[]));
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  private lastSeq(): number {
    return (this.sql.exec<{ seq: number | null }>("SELECT max(seq) AS seq FROM messages").one().seq ?? 0) as number;
  }

  private listen(request: Request, url: URL): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return Response.json({ error: "Expected a WebSocket upgrade" }, { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ connectedAt: Date.now() } satisfies Attachment);

    const last = this.lastSeq();
    server.send(JSON.stringify({ type: "hello", seq: last, at: new Date().toISOString() } satisfies Outgoing));
    const sinceParam = url.searchParams.get("since");
    if (sinceParam !== null) {
      const since = Number(sinceParam);
      const oldest = (this.sql.exec<{ seq: number | null }>("SELECT min(seq) AS seq FROM messages").one().seq ?? last + 1) as number;
      // Ahead of us means this topic was forgotten (idle) since; behind the oldest kept means a gap.
      if (!Number.isInteger(since) || since < 0 || since > last || since < oldest - 1) {
        server.send(JSON.stringify({ type: "reset", seq: last, at: new Date().toISOString() } satisfies Outgoing));
      } else {
        for (const row of this.sql.exec<{ body: string }>("SELECT body FROM messages WHERE seq > ? ORDER BY seq", since)) server.send(row.body);
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  private async publish(messages: LiveMessage[]): Promise<{ seq: number; listeners: number }> {
    const at = new Date().toISOString();
    let seq = this.lastSeq();
    const out: string[] = [];
    for (const m of messages) {
      if (m.ephemeral) {
        out.push(JSON.stringify({ ...m, at } satisfies Outgoing));
        continue;
      }
      const body = JSON.stringify({ ...m, seq: ++seq, at } satisfies Outgoing);
      this.sql.exec("INSERT INTO messages (seq, body) VALUES (?, ?)", seq, body);
      out.push(body);
    }
    this.sql.exec("DELETE FROM messages WHERE seq <= ?", seq - KEEP);

    let listeners = 0;
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a && now - a.connectedAt > MAX_SOCKET_AGE_MS) {
        safely(() => ws.close(4001, "Reconnect to confirm access"));
        continue;
      }
      listeners++;
      for (const body of out) safely(() => ws.send(body));
    }
    await this.ctx.storage.setAlarm(now + IDLE_MS);
    return { seq, listeners };
  }

  /** Idle for IDLE_MS: forget the messages, unless someone is still listening. */
  async alarm(): Promise<void> {
    if (this.ctx.getWebSockets().length) await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
    else {
      await this.ctx.storage.deleteAll();
      this.createTable();
    }
  }

  /** Listeners only send keep-alives, answered by the auto-response; anything else is ignored. */
  async webSocketMessage(): Promise<void> {}

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    safely(() => ws.close(code === 1005 ? 1000 : code, reason));
  }
}

/** A socket can be closing while we write to it; that listener simply misses the message. */
function safely(fn: () => void) {
  try {
    fn();
  } catch {
    // ignored
  }
}
