import { describe, expect, it } from "vitest";
import { codeSender, codeSenderFromEnv, smsMisrSender, whatsAppSender } from "../apps/api/src/code-senders";

/** Sign-in code senders: WhatsApp template, SMS Misr OTP, and the WhatsApp → SMS fallback. */
type Call = { url: string; init: RequestInit };
const fake = (answers: (Response | (() => Response))[]) => {
  const calls: Call[] = [];
  const http = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const a = answers.shift();
    if (!a) throw new Error("no answer");
    return typeof a === "function" ? a() : a;
  }) as unknown as typeof fetch;
  return { calls, http };
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const to = { phone: "+201001234567", phoneKey: "201001234567" };

describe("code senders", () => {
  it("sends the WhatsApp authentication template with the code in body and button", async () => {
    const { calls, http } = fake([json({ messages: [{ id: "wamid.1" }] })]);
    await whatsAppSender({ token: "T", phoneNumberId: "123", template: "sign_in_code" }, http)("201001234567", "482913", "ar");
    expect(calls[0]!.url).toBe("https://graph.facebook.com/v25.0/123/messages");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer T");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ messaging_product: "whatsapp", to: "201001234567", type: "template", template: { name: "sign_in_code", language: { code: "ar" } } });
    expect(body.template.components).toEqual([
      { type: "body", parameters: [{ type: "text", text: "482913" }] },
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "482913" }] },
    ]);
  });

  it("calls SMS Misr's OTP API and treats anything but 4901 as a failure", async () => {
    const { calls, http } = fake([json({ code: "4901" }), json({ code: "4903" })]);
    const sms = smsMisrSender({ username: "u", password: "p", sender: "s", template: "tpl" }, http);
    await sms("201001234567", "482913");
    const q = new URL(calls[0]!.url).searchParams;
    expect(new URL(calls[0]!.url).origin + new URL(calls[0]!.url).pathname).toBe("https://smsmisr.com/api/OTP/");
    expect(Object.fromEntries(q)).toEqual({ environment: "1", username: "u", password: "p", sender: "s", mobile: "201001234567", template: "tpl", otp: "482913" });
    await expect(sms("201001234567", "111111")).rejects.toThrow(/4903/);
  });

  it("falls back from WhatsApp to SMS and reports the channel used", async () => {
    const { calls, http } = fake([json({ error: { code: 131026, message: "Message undeliverable" } }, 400), json({ code: "4901" })]);
    const sender = codeSenderFromEnv({ WHATSAPP_TOKEN: "T", WHATSAPP_PHONE_NUMBER_ID: "1", SMSMISR_USERNAME: "u", SMSMISR_PASSWORD: "p", SMSMISR_SENDER: "s", SMSMISR_TEMPLATE: "t" }, http)!;
    expect(sender.channels).toEqual(["whatsapp", "sms"]);
    expect(await sender.send(to, "482913", "whatsapp", "en")).toBe("sms");
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["graph.facebook.com", "smsmisr.com"]);
  });

  it("goes straight to SMS when asked, and is off without secrets", async () => {
    const { calls, http } = fake([json({ code: "4901" })]);
    const sender = codeSender({ whatsapp: async () => undefined, sms: smsMisrSender({ username: "u", password: "p", sender: "s", template: "t" }, http) })!;
    expect(await sender.send(to, "000001", "sms", "ar")).toBe("sms");
    expect(calls).toHaveLength(1);
    expect(codeSenderFromEnv({})).toBeNull();
    expect(codeSenderFromEnv({ WHATSAPP_TOKEN: "T" })).toBeNull();
    const waOnly = codeSender({ whatsapp: async () => { throw new Error("down"); } })!;
    await expect(waOnly.send(to, "000001", "whatsapp", "ar")).rejects.toThrow("down");
  });
});
