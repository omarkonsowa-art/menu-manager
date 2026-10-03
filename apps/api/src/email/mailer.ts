/**
 * Outgoing email. The API only depends on this interface, so the provider can change without
 * touching the routes. Production uses Resend's HTTP API (works from Workers, no SMTP needed);
 * development and tests keep messages in memory and print the links to the console.
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Short machine-readable kind, e.g. "invite" or "reset". Lets tests and logs tell messages apart. */
  tag: string;
}

export interface Mailer {
  send(message: EmailMessage): Promise<void>;
  /**
   * False when messages never reach an inbox (no email provider set up, as on staging today). The API
   * then hands invite and reset links back to the admin who asked, to pass on themselves.
   */
  readonly delivers?: boolean;
}

export class ResendMailer implements Mailer {
  constructor(
    private readonly apiKey: string,
    /** Verified sender, e.g. "Menu <no-reply@menus.example.com>". */
    private readonly from: string,
    // Wrapped: Workers reject a bare `fetch` called as a method ("Illegal invocation").
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async send(m: EmailMessage): Promise<void> {
    const res = await this.fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: this.from, to: [m.to], subject: m.subject, text: m.text, html: m.html, tags: [{ name: "kind", value: m.tag }] }),
    });
    if (!res.ok) throw new Error(`Email provider rejected the message (${res.status}): ${await res.text()}`);
  }
}

/** Keeps every message in memory. Used by tests and local development. */
export class MemoryMailer implements Mailer {
  readonly sent: EmailMessage[] = [];
  constructor(
    private readonly log = false,
    /** The console mailer (log on) delivers nothing; tests keep the default unless they test that. */
    readonly delivers = !log,
  ) {}

  async send(m: EmailMessage): Promise<void> {
    this.sent.push(m);
    if (this.log) console.log(`\n[email to ${m.to}] ${m.subject}\n${m.text}\n`);
  }

  /** Latest message to an address, optionally of one kind. */
  last(to: string, tag?: string): EmailMessage | undefined {
    return this.sent.filter((m) => m.to === to && (!tag || m.tag === tag)).at(-1);
  }
}

/** Picks the provider from environment settings: Resend when RESEND_API_KEY and EMAIL_FROM are set, otherwise the console. */
export function mailerFromEnv(env: { RESEND_API_KEY?: string; EMAIL_FROM?: string }): Mailer {
  if (env.RESEND_API_KEY && env.EMAIL_FROM) return new ResendMailer(env.RESEND_API_KEY, env.EMAIL_FROM);
  return new MemoryMailer(true);
}
