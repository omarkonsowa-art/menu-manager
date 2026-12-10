import type { CodeChannel, CodeSender } from "./customer-auth";

/**
 * Real senders for guest app sign-in codes. Omar's choice (2026-12-10): WhatsApp first, local SMS as
 * the fallback. Each one is switched on only by its secrets; with none set, codeSenderFromEnv returns
 * null and sign-in stays in staging test mode (or 503 on production).
 *
 * WhatsApp: Meta Cloud API, an approved "authentication" template with a copy-code button. The code
 *   goes in the body and in the button, as Meta requires.
 * SMS: SMS Misr's OTP API, with a template approved in their portal.
 */

type Fetch = typeof fetch;

export interface WhatsAppConfig {
  token: string;
  phoneNumberId: string;
  /** The approved authentication template, in Arabic and English. */
  template: string;
  apiVersion?: string;
}

export function whatsAppSender(cfg: WhatsAppConfig, http: Fetch = fetch) {
  const url = `https://graph.facebook.com/${cfg.apiVersion ?? "v25.0"}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
  return async (phoneKey: string, code: string, lang: "ar" | "en") => {
    const res = await http(url, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phoneKey,
        type: "template",
        template: {
          name: cfg.template,
          language: { code: lang === "en" ? "en" : "ar" },
          components: [
            { type: "body", parameters: [{ type: "text", text: code }] },
            { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
          ],
        },
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { code?: number; message?: string } } | null;
      throw new Error(`WhatsApp ${res.status}${body?.error?.code ? ` (${body.error.code})` : ""}: ${body?.error?.message ?? "send failed"}`);
    }
  };
}

export interface SmsMisrConfig {
  username: string;
  password: string;
  /** The sender id SMS Misr gave the account. */
  sender: string;
  /** The OTP template token from the SMS Misr portal (Arabic and English share it). */
  template: string;
  /** "1" live, "2" SMS Misr's test environment (nothing is delivered). */
  environment?: string;
}

/** SMS Misr answers "4901" when the message is accepted. */
const SMS_MISR_OK = "4901";

export function smsMisrSender(cfg: SmsMisrConfig, http: Fetch = fetch) {
  return async (phoneKey: string, code: string) => {
    const q = new URLSearchParams({ environment: cfg.environment ?? "1", username: cfg.username, password: cfg.password, sender: cfg.sender, mobile: phoneKey, template: cfg.template, otp: code });
    const res = await http(`https://smsmisr.com/api/OTP/?${q}`, { method: "POST" });
    const body = (await res.json().catch(() => null)) as { code?: string | number } | null;
    if (!res.ok || String(body?.code) !== SMS_MISR_OK) throw new Error(`SMS Misr ${res.status}: code ${body?.code ?? "none"}`);
  };
}

/**
 * One CodeSender over the channels that are set up. The guest's choice is honoured when possible;
 * otherwise WhatsApp first. If WhatsApp refuses (number not on WhatsApp, template problem), the same
 * code goes by SMS and the answer says sms.
 */
export function codeSender(parts: { whatsapp?: ReturnType<typeof whatsAppSender>; sms?: ReturnType<typeof smsMisrSender> }): CodeSender | null {
  const channels: CodeChannel[] = [...(parts.whatsapp ? (["whatsapp"] as const) : []), ...(parts.sms ? (["sms"] as const) : [])];
  if (!channels.length) return null;
  return {
    channels,
    async send(to, code, channel, lang) {
      if (channel === "whatsapp" && parts.whatsapp) {
        try {
          await parts.whatsapp(to.phoneKey, code, lang);
          return "whatsapp";
        } catch (err) {
          if (!parts.sms) throw err;
          console.error("WhatsApp code failed, trying SMS", err instanceof Error ? err.message : err);
        }
      }
      if (!parts.sms) throw new Error(`No sender for ${channel}`);
      await parts.sms(to.phoneKey, code);
      return "sms";
    },
  };
}

/** From the API worker's secrets. Unset secrets leave that channel off. */
export function codeSenderFromEnv(env: Record<string, string | undefined>, http: Fetch = fetch): CodeSender | null {
  const whatsapp =
    env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID
      ? whatsAppSender({ token: env.WHATSAPP_TOKEN, phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID, template: env.WHATSAPP_CODE_TEMPLATE || "sign_in_code", apiVersion: env.WHATSAPP_API_VERSION || undefined }, http)
      : undefined;
  const sms =
    env.SMSMISR_USERNAME && env.SMSMISR_PASSWORD && env.SMSMISR_SENDER && env.SMSMISR_TEMPLATE
      ? smsMisrSender({ username: env.SMSMISR_USERNAME, password: env.SMSMISR_PASSWORD, sender: env.SMSMISR_SENDER, template: env.SMSMISR_TEMPLATE, environment: env.SMSMISR_ENV || undefined }, http)
      : undefined;
  return codeSender({ whatsapp, sms });
}
