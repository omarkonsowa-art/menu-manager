import type { Locale, SnapshotProduct } from "@menu/core";
import { esc, money, offNow, pick, priceShown, say, selectionNames, unitPrice, viewAt, type MenuData, type OrderLine } from "./view";
import type { CheckoutContext } from "./checkout-types";

/*
 * Guest checkout (Crumb Delivery), loaded only when a guest taps "Order for delivery" on a branch
 * that takes online orders. It sends the Order to /m/<token>/order; the API prices every line from
 * the live menu again and answers with the order number staff type into the POS. Where the branch
 * takes online payment, the guest may pay by card, wallet or Apple Pay on the provider's page instead:
 * the order goes in once the payment is confirmed, and the guest comes back to ?payment=<id>.
 */

const S = {
  en: {
    title: "Checkout",
    back: "Back to order",
    delivery: "Delivery",
    pickup: "Pickup",
    name: "Your name",
    phone: "Mobile number",
    address: "Delivery address",
    addressHint: "Street, building, floor, apartment",
    area: "Area (optional)",
    pin: "Use my location",
    pinOn: "Location added",
    pinFailed: "Couldn't get your location. Type the address instead.",
    notes: "Notes for the restaurant (optional)",
    pay: "Payment",
    cash: "Cash on delivery",
    cashPickup: "Pay at the restaurant",
    subtotal: "Subtotal",
    fee: "Delivery fee",
    feeLater: "Calculated next",
    total: "Total",
    place: "Place order",
    sending: "Sending…",
    left: (n: number) => (n === 1 ? "One dish isn't available now and was left out." : `${n} dishes aren't available now and were left out.`),
    empty: "Nothing in your order can be ordered right now.",
    needName: "Add your name",
    needPhone: "Add a mobile number we can call",
    needAddress: "Add the delivery address",
    failed: "Couldn't send your order. Check your connection and try again.",
    thanks: "Order placed",
    number: "Your order number",
    keep: "Keep this number. The restaurant will call you if anything needs checking.",
    paid: (v: string) => `Pay ${v} in cash when it arrives.`,
    paidPickup: (v: string) => `Pay ${v} when you collect it.`,
    done: "Done",
    online: "Pay online",
    onlineHow: "Your card details go straight to Paymob, our payment partner.",
    methods: "Payment method",
    card: "Credit or debit card",
    wallet: "Mobile wallet",
    walletHow: "Vodafone Cash and other wallets, on Paymob's page.",
    toPay: "Continue to payment",
    checking: "Checking your payment…",
    payFailed: "The payment didn't go through, so no order was sent. Try again or pay cash.",
    payWait: "Your bank hasn't confirmed the payment yet. Don't pay again: check in a moment.",
    cardName: "Name on card",
    cardNumber: "Card number",
    cardExpiry: "MM/YY",
    cardCvv: "CVV",
    cardLabel: "Card details",
    cardSaved: "Saved cards",
    needNumber: "Enter the card number",
    badNumber: "That card number isn't right",
    needExpiry: "Enter the expiry date",
    badExpiry: "That expiry date isn't right",
    needCvv: "Enter the CVV",
    needCardName: "Enter the name on the card",
    payNow: (v: string) => `Pay ${v}`,
    checkAgain: "Check again",
    retry: "Back to checkout",
    paidOnline: (v: string) => `Paid ${v} online.`,
  },
  ar: {
    title: "إتمام الطلب",
    back: "العودة إلى الطلب",
    delivery: "توصيل",
    pickup: "استلام من المطعم",
    name: "الاسم",
    phone: "رقم الموبايل",
    address: "عنوان التوصيل",
    addressHint: "الشارع، العمارة، الدور، الشقة",
    area: "المنطقة (اختياري)",
    pin: "استخدم موقعي",
    pinOn: "تمت إضافة الموقع",
    pinFailed: "تعذّر تحديد موقعك. اكتب العنوان بدلًا من ذلك.",
    notes: "ملاحظات للمطعم (اختياري)",
    pay: "الدفع",
    cash: "الدفع نقدًا عند الاستلام",
    cashPickup: "الدفع في المطعم",
    subtotal: "المجموع",
    fee: "رسوم التوصيل",
    feeLater: "تُحسب بعد قليل",
    total: "الإجمالي",
    place: "أرسل الطلب",
    sending: "جارٍ الإرسال…",
    left: (n: number) => (n === 1 ? "طبق غير متاح الآن ولم يُضَف إلى الطلب." : `${n} أطباق غير متاحة الآن ولم تُضَف إلى الطلب.`),
    empty: "لا يوجد في طلبك ما يمكن طلبه الآن.",
    needName: "اكتب اسمك",
    needPhone: "اكتب رقم موبايل يمكننا الاتصال به",
    needAddress: "اكتب عنوان التوصيل",
    failed: "تعذّر إرسال طلبك. تأكد من الاتصال وحاول مرة أخرى.",
    thanks: "تم إرسال الطلب",
    number: "رقم طلبك",
    keep: "احتفظ بهذا الرقم. سيتصل بك المطعم إذا احتاج إلى تأكيد أي شيء.",
    paid: (v: string) => `ادفع ${v} نقدًا عند الاستلام.`,
    paidPickup: (v: string) => `ادفع ${v} عند الاستلام من المطعم.`,
    done: "تم",
    online: "ادفع أونلاين",
    onlineHow: "بيانات بطاقتك تذهب مباشرة إلى Paymob، شريك الدفع لدينا.",
    methods: "طريقة الدفع",
    card: "بطاقة ائتمان أو خصم",
    wallet: "محفظة موبايل",
    walletHow: "فودافون كاش وباقي المحافظ، من صفحة Paymob.",
    toPay: "متابعة الدفع",
    checking: "جارٍ التأكد من الدفع…",
    payFailed: "لم يتم الدفع، لذلك لم يُرسل الطلب. حاول مرة أخرى أو ادفع نقدًا.",
    payWait: "البنك لم يؤكد الدفع بعد. لا تدفع مرة أخرى، وتحقّق بعد قليل.",
    cardName: "الاسم على البطاقة",
    cardNumber: "رقم البطاقة",
    cardExpiry: "شهر/سنة",
    cardCvv: "رمز الأمان",
    cardLabel: "بيانات البطاقة",
    cardSaved: "البطاقات المحفوظة",
    needNumber: "اكتب رقم البطاقة",
    badNumber: "رقم البطاقة غير صحيح",
    needExpiry: "اكتب تاريخ الانتهاء",
    badExpiry: "تاريخ الانتهاء غير صحيح",
    needCvv: "اكتب رمز الأمان",
    needCardName: "اكتب الاسم على البطاقة",
    payNow: (v: string) => `ادفع ${v}`,
    checkAgain: "تحقّق مرة أخرى",
    retry: "العودة إلى الطلب",
    paidOnline: (v: string) => `تم دفع ${v} أونلاين.`,
  },
} as const;

const CSS = `.co label{display:block;margin:12px 0 0;font-size:13px;color:var(--muted)}
.co input,.co textarea{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:11px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--ink);font:inherit;font-size:16px}
.co textarea{min-height:64px;resize:vertical}
.co .seg{display:flex;gap:6px;background:var(--bg);border-radius:12px;padding:4px;margin-top:12px}
.co .seg button{flex:1;border:0;border-radius:9px;padding:10px;background:transparent;color:var(--ink);font:inherit;font-weight:600}
.co .seg button[aria-pressed=true]{background:var(--surface);box-shadow:0 1px 3px rgba(0,0,0,.15)}
.co .pin{margin-top:8px;border:1px dashed var(--line);background:transparent;color:var(--ink);border-radius:10px;padding:9px 12px;font:inherit;width:100%}
.co .pin.on{border-style:solid;border-color:var(--gold-fill)}
.co .sum{margin-top:14px;border-top:1px solid var(--line);padding-top:8px;font-variant-numeric:tabular-nums}
.co .sum div{display:flex;justify-content:space-between;padding:3px 0}
.co .sum .tot{font-weight:700;font-size:17px;border-top:2px solid var(--ink);margin-top:6px;padding-top:8px}
.co .ln{display:flex;justify-content:space-between;gap:10px;font-size:14px;padding:3px 0}
.co .ln small{display:block;color:var(--muted)}
.co .err{color:#B3261E;margin:10px 0 0;font-size:14px}
.co .note{color:var(--muted);font-size:13px;margin:8px 0 0}
.co .send{width:100%;margin-top:14px}
.co .pms{margin-top:10px;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--surface)}
.co .pms button{display:flex;align-items:center;gap:12px;width:100%;padding:15px 14px;border:0;background:transparent;color:var(--ink);font:inherit;font-weight:600;text-align:start}
.co .pms button+button{border-top:1px solid var(--line)}
.co .pms i{font-style:normal;width:36px;text-align:center}
.co .pms span{flex:1}
.co .pms b{width:20px;height:20px;border-radius:50%;border:2px solid var(--muted);box-sizing:border-box}
.co .pms [aria-checked=true] b{border:6px solid var(--ink)}
.co .apay{background:#000;color:#fff;border:0;border-radius:12px;font-size:20px;font-weight:600}
.co .done{text-align:center;padding:12px 0 8px}
.co .num{font-size:40px;font-weight:800;letter-spacing:.02em;margin:6px 0 10px;direction:ltr;user-select:all}`;

const CONTACT_KEY = "menu-guest-contact";
type Contact = { name?: string; phone?: string; address?: string; area?: string };
const loadContact = (): Contact => {
  try {
    return JSON.parse(localStorage.getItem(CONTACT_KEY) ?? "{}") as Contact;
  } catch {
    return {};
  }
};
const saveContact = (c: Contact) => {
  try {
    localStorage.setItem(CONTACT_KEY, JSON.stringify(c));
  } catch {
    /* private mode: nothing remembered */
  }
};

interface Quote {
  subtotal: number;
  deliveryFee: number;
  total: number;
  deliverable: boolean;
  message?: string;
  /** The branch takes online payment (card, wallet, Apple Pay). */
  payOnline?: boolean;
  /** The ways to pay online that are set up, in list order. */
  payMethods?: PayMethod[];
}

/** GET /m/<token>/payment/<id>: how an online payment went, and the order once paid. */
interface PaymentState {
  state: "pending" | "paid" | "failed" | "refunded";
  total: number;
  order: { number: string; total: number } | null;
}

type PayMethod = "card" | "apple_pay" | "wallet";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Paymob's embedded card and Apple Pay fields (Pixel), pinned, loaded only when a guest pays online. */
const PIXEL_BASE = "https://cdn.jsdelivr.net/npm/paymob-pixel@1.2.10";
const PIXEL_SRC = `${PIXEL_BASE}/main.js`;
/** The stylesheets Paymob's docs load with Pixel; without them its fields render unstyled. */
const PIXEL_CSS = [`${PIXEL_BASE}/styles.css`, `${PIXEL_BASE}/main.css`];
type PixelOptions = Record<string, unknown>;
declare global {
  interface Window {
    Pixel?: new (o: PixelOptions) => unknown;
  }
}
let pixelScript: Promise<void> | null = null;
const loadPixel = () =>
  (pixelScript ??= new Promise<void>((ok, no) => {
    for (const href of PIXEL_CSS) {
      const css = document.head.appendChild(document.createElement("link"));
      css.rel = "stylesheet";
      css.href = href;
    }
    const el = document.head.appendChild(document.createElement("script"));
    el.type = "module";
    el.onload = () => ok();
    el.onerror = () => {
      pixelScript = null;
      no(new Error("pixel"));
    };
    el.src = PIXEL_SRC;
  }));

/** Theme colours of the menu page, so Paymob's fields look like ours. */
const cssVar = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** The lines that can be ordered now, with what they cost here (the API prices them again). */
export function orderable(data: MenuData, lines: OrderLine[], at = new Date()) {
  const off = offNow(data, at);
  const tz = viewAt(data, at).timezone;
  const ok: { line: OrderLine; product: SnapshotProduct; amount: number }[] = [];
  let left = 0;
  for (const l of lines) {
    const p = data.products[l.pid];
    if (!p || p.availability === "sold_out" || off.has(l.pid)) {
      left++;
      continue;
    }
    ok.push({ line: l, product: p, amount: unitPrice(p, l.sel, priceShown(p, at, tz)) * l.qty });
  }
  return { ok, left };
}

/** The request body for /m/<token>/order: dishes and options by id, never prices. */
export const orderItems = (ok: ReturnType<typeof orderable>["ok"]) =>
  ok.map(({ line }) => ({ itemId: line.pid, quantity: line.qty, optionIds: Object.values(line.sel).flat() }));

async function post<T>(url: string, body: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string | null }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store", credentials: "omit" });
    const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (res.ok && json) return { ok: true, data: json };
    return { ok: false, error: json?.error ?? null };
  } catch {
    return { ok: false, error: null };
  }
}

/** The order number screen, for cash and paid-online orders alike. */
function showDone(ctx: CheckoutContext, number: string, note: string) {
  const s = S[ctx.lang];
  const done = ctx.sheet(`<div class="grab"></div>
<div class="sheet-head"><h2>${s.thanks}</h2><button type="button" class="x" data-close aria-label="${s.done}">✕</button></div>
<div class="co done"><p>${s.number}</p><div class="num">${esc(number)}</div>
<p>${esc(pick(ctx.data.brand.name, ctx.lang))}</p>
<p class="note">${esc(note)}</p>
<p class="note">${s.keep}</p>
<button type="button" class="primary send" data-close>${s.done}</button></div>`);
  done.addEventListener("click", (ev) => {
    if ((ev.target as Element).closest("[data-close]")) ctx.close();
  });
}

/**
 * Paying inside our own checkout: Paymob's fields (card, Apple Pay) drawn in our sheet, in our colours
 * and language. Card details go only into Paymob's fields. When Paymob says it's done (or the bank's
 * check sends the guest away and back), the payment's outcome is read from our API as usual.
 * If the fields can't load, the guest goes to Paymob's page instead, so the order isn't lost.
 */
async function payHere(ctx: CheckoutContext, pay: { paymentId: string; checkoutUrl: string; total: number; method: PayMethod; embed: { publicKey: string; clientSecret: string } }) {
  const s = S[ctx.lang];
  const rtl = ctx.lang === "ar";
  const el = ctx.sheet(`<div class="grab"></div>
<div class="sheet-head"><h2>${pay.method === "apple_pay" ? "Apple Pay" : s.card}</h2><button type="button" class="x" data-close aria-label="${s.back}">✕</button></div>
<div class="co"><div class="sum"><div class="tot"><span>${s.total}</span><span>${esc(money(pay.total, ctx.data, ctx.lang))}</span></div></div>
<p class="note">${s.onlineHow}</p><div id="paymob-pixel" style="margin-top:12px;min-height:220px"></div></div>`);
  el.addEventListener("click", (ev) => {
    if ((ev.target as Element).closest("[data-close]")) ctx.back();
  });
  try {
    await loadPixel();
    if (!window.Pixel) throw new Error("pixel");
    new window.Pixel({
      publicKey: pay.embed.publicKey,
      clientSecret: pay.embed.clientSecret,
      paymentMethods: [pay.method === "apple_pay" ? "apple-pay" : "card"],
      elementId: "paymob-pixel",
      afterPaymentComplete: () => void paymentReturn(ctx, pay.paymentId),
      customStyle: {
        Direction: rtl ? "rtl" : "ltr",
        Color_Primary: cssVar("--gold-fill", "#C9A23F"),
        Text_Color_For_Payment_Button: cssVar("--ink", "#1A1A1A"),
        Color_Container: cssVar("--surface", "#FFFFFF"),
        Color_Border_Input_Fields: cssVar("--line", "#DDDDDD"),
        Text_Color_For_Label: cssVar("--muted", "#666666"),
        Text_Color_For_Input_Fields: cssVar("--ink", "#1A1A1A"),
        Radius_Border: "10",
        Font_Size_Input_Fields: "16",
        Label_Text: { cardLabel: s.cardLabel, savedCardsLabel: s.cardSaved },
        Placeholder_Text: { holderName: s.cardName, cardNumber: s.cardNumber, expiryDate: s.cardExpiry, securityCode: s.cardCvv },
        Error_Text: {
          cardNumber: { required: s.needNumber, invalid: s.badNumber },
          expiryDate: { required: s.needExpiry, invalid: s.badExpiry },
          securityCode: s.needCvv,
          holderName: s.needCardName,
        },
        Button_Text: { payBtn: s.payNow(money(pay.total, ctx.data, ctx.lang)) },
      },
    });
  } catch {
    location.assign(pay.checkoutUrl);
  }
}

/**
 * Back from the payment page: the provider tells the API (not this page) whether the money came, so
 * ask for a little while. Paid: the order went in, so show its number and empty the Order. Failed:
 * nothing was ordered; the Order is still there to try again.
 */
async function paymentReturn(ctx: CheckoutContext, id: string) {
  const s = S[ctx.lang];
  if (!document.getElementById("co-css")) document.head.insertAdjacentHTML("beforeend", `<style id="co-css">${CSS}</style>`);
  const wait = (text: string, button?: string) => {
    const el = ctx.sheet(`<div class="grab"></div>
<div class="sheet-head"><h2>${s.pay}</h2><button type="button" class="x" data-close aria-label="${s.back}">✕</button></div>
<div class="co done"><p>${esc(text)}</p>${button ? `<button type="button" class="primary send" data-again>${button}</button>` : ""}</div>`);
    el.addEventListener("click", (ev) => {
      const t = ev.target as Element;
      if (t.closest("[data-close]")) ctx.close();
      else if (t.closest("[data-again]")) button === s.retry ? checkout({ ...ctx, payment: undefined }) : void paymentReturn(ctx, id);
    });
  };
  wait(s.checking);
  for (let i = 0; i < 20; i++) {
    let r: PaymentState | null = null;
    try {
      const res = await fetch(`/m/${ctx.token}/payment/${encodeURIComponent(id)}?lang=${ctx.lang}`, { cache: "no-store", credentials: "omit" });
      r = res.ok ? ((await res.json()) as PaymentState) : null;
    } catch {
      /* offline for a moment: ask again */
    }
    if (r?.state === "paid" && r.order) {
      ctx.placed();
      return showDone(ctx, r.order.number, s.paidOnline(money(r.order.total, ctx.data, ctx.lang)));
    }
    if (r?.state === "failed" || r?.state === "refunded") return wait(s.payFailed, s.retry);
    await sleep(i < 5 ? 1500 : 3000);
  }
  wait(s.payWait, s.checkAgain);
}

function checkout(ctx: CheckoutContext) {
  if (ctx.payment) return void paymentReturn(ctx, ctx.payment);
  const lang: Locale = ctx.lang;
  const s = S[lang];
  const fmt = (v: number) => money(v, ctx.data, lang);
  if (!document.getElementById("co-css")) document.head.insertAdjacentHTML("beforeend", `<style id="co-css">${CSS}</style>`);
  const { ok, left } = orderable(ctx.data, ctx.lines);
  const subtotal = ok.reduce((n, l) => n + l.amount, 0);
  const contact = loadContact();
  let channel: "delivery" | "pickup" = "delivery";
  let pin: { lat: number; lng: number } | null = null;
  let quote: Quote | null = null;
  let sending = false;
  let paying: "cash" | PayMethod = "cash";
  // Apple Pay only where the browser has it (Safari on Apple devices).
  const applePay = typeof (window as { ApplePaySession?: unknown }).ApplePaySession !== "undefined";
  const label = (m: "cash" | PayMethod) => (m === "cash" ? (channel === "pickup" ? s.cashPickup : s.cash) : m === "card" ? s.card : m === "wallet" ? s.wallet : "Apple Pay");

  const lines = ok
    .map(({ line, product, amount }) => {
      const det = selectionNames(product, line.sel, lang);
      return `<div class="ln"><span>${line.qty}× ${say(product.name, lang)}${det.length ? `<small>${det.map(esc).join(" · ")}</small>` : ""}</span><span>${esc(fmt(amount))}</span></div>`;
    })
    .join("");
  const sheet = ctx.sheet(`<div class="grab"></div>
<div class="sheet-head"><h2>${s.title}</h2><button type="button" class="x" data-close aria-label="${s.back}">✕</button></div>
<form class="co" novalidate>
<div class="seg" role="group"><button type="button" data-ch="delivery" aria-pressed="true">${s.delivery}</button><button type="button" data-ch="pickup" aria-pressed="false">${s.pickup}</button></div>
<label>${s.name}<input name="name" autocomplete="name" maxlength="200" required value="${esc(contact.name ?? "")}"></label>
<label>${s.phone}<input name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="40" dir="ltr" required value="${esc(contact.phone ?? "")}"></label>
<div data-addr>
<label>${s.address}<textarea name="address" autocomplete="street-address" maxlength="500" placeholder="${s.addressHint}" required>${esc(contact.address ?? "")}</textarea></label>
<label>${s.area}<input name="area" maxlength="200" value="${esc(contact.area ?? "")}"></label>
<button type="button" class="pin" data-pin>📍 ${s.pin}</button>
</div>
<label>${s.notes}<textarea name="notes" maxlength="1000"></textarea></label>
<div class="sum">${lines}
${left ? `<p class="note">${s.left(left)}</p>` : ""}
<div><span>${s.subtotal}</span><span data-sub>${esc(fmt(subtotal))}</span></div>
<div data-feerow><span>${s.fee}</span><span data-fee>${s.feeLater}</span></div>
<div class="tot"><span>${s.total}</span><span data-tot>${esc(fmt(subtotal))}</span></div>
<div><span>${s.pay}</span><span data-pay>${s.cash}</span></div>
</div>
<div data-pmwrap hidden><p class="note">${s.methods}</p><div class="pms" role="radiogroup" data-pms></div></div>
<p class="note" data-how hidden></p>
<p class="err" data-err role="alert" hidden></p>
<button type="submit" class="primary send" data-send${ok.length ? "" : " disabled"}>${s.place}</button>
</form>`);
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => sheet.querySelector(sel) as T;
  const form = $<HTMLFormElement>("form");
  const field = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value.trim();
  const err = (m: string | null) => {
    const e = $("[data-err]");
    e.hidden = !m;
    e.textContent = m ?? "";
  };
  if (!ok.length) err(s.empty);

  const body = () => ({
    // The API answers problems in the guest's language.
    lang,
    channel,
    customer: { name: field("name"), phone: field("phone") },
    ...(channel === "delivery" ? { address: { text: field("address"), area: field("area") || null, lat: pin?.lat ?? null, lng: pin?.lng ?? null } } : {}),
    items: orderItems(ok),
    notes: field("notes") || null,
    paymentType: "cash",
    ...(paying !== "cash" ? { payment: "online", method: paying, returnTo: "web" } : {}),
  });

  const showTotals = () => {
    const fee = channel === "pickup" ? 0 : quote?.deliveryFee;
    $("[data-feerow]").hidden = channel === "pickup";
    $("[data-fee]").textContent = fee == null ? s.feeLater : fmt(fee);
    $("[data-sub]").textContent = fmt(quote?.subtotal ?? subtotal);
    $("[data-tot]").textContent = fmt(quote ? quote.total : subtotal + (fee ?? 0));
    const cashText = channel === "pickup" ? s.cashPickup : s.cash;
    // Online payment only where the branch has it (Omar's reference: one list, a round button each).
    const methods = quote?.payOnline ? (quote.payMethods ?? ["card"]).filter((m) => m !== "apple_pay" || applePay) : [];
    if (paying !== "cash" && !methods.includes(paying)) paying = "cash";
    $("[data-pay]").textContent = methods.length ? label(paying) : cashText;
    $("[data-pmwrap]").hidden = !methods.length;
    $("[data-pms]").innerHTML = (["cash", ...methods] as ("cash" | PayMethod)[])
      .map((m) => `<button type="button" role="radio" data-pm="${m}" aria-checked="${m === paying}"><i>${m === "cash" ? "💵" : m === "card" ? "💳" : m === "wallet" ? "📱" : "\uF8FF"}</i><span>${esc(label(m))}</span><b></b></button>`)
      .join("");
    const how = $("[data-how]");
    how.hidden = paying === "cash";
    how.textContent = paying === "wallet" ? s.walletHow : s.onlineHow;
    const send = $<HTMLButtonElement>("[data-send]");
    send.classList.toggle("apay", paying === "apple_pay");
    if (!sending) send.textContent = paying === "apple_pay" ? "\uF8FFPay" : paying !== "cash" ? s.toPay : s.place;
  };
  let asked = 0;
  const askQuote = async () => {
    if (!ok.length) return;
    const n = ++asked;
    quote = null;
    showTotals();
    const r = await post<Quote>(`/m/${ctx.token}/order/quote`, { lang, channel, items: orderItems(ok), ...(channel === "delivery" && (field("address") || pin) ? { address: { text: field("address"), area: field("area") || null, lat: pin?.lat ?? null, lng: pin?.lng ?? null } } : {}) });
    if (n !== asked) return;
    if (r.ok) {
      quote = r.data;
      err(quote.deliverable ? null : (quote.message ?? null));
    } else if (r.error) err(r.error);
    showTotals();
  };

  sheet.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button");
    if (!b) return;
    if (b.hasAttribute("data-close")) return ctx.back();
    if (b.dataset.pm && !sending) {
      paying = b.dataset.pm as typeof paying;
      showTotals();
    }
    if (b.dataset.ch && b.dataset.ch !== channel && !sending) {
      channel = b.dataset.ch as typeof channel;
      for (const x of sheet.querySelectorAll<HTMLButtonElement>("[data-ch]")) x.setAttribute("aria-pressed", String(x.dataset.ch === channel));
      $("[data-addr]").hidden = channel === "pickup";
      void askQuote();
    }
    if (b.hasAttribute("data-pin")) {
      if (!navigator.geolocation) return err(s.pinFailed);
      b.disabled = true;
      navigator.geolocation.getCurrentPosition(
        (p) => {
          pin = { lat: p.coords.latitude, lng: p.coords.longitude };
          b.disabled = false;
          b.classList.add("on");
          b.textContent = `✓ ${s.pinOn}`;
          void askQuote();
        },
        () => {
          b.disabled = false;
          err(s.pinFailed);
        },
        { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
      );
    }
  });
  // A new address can change the fee once zones are on; ask again when the guest leaves the field.
  form.addEventListener("change", (e) => {
    const n = (e.target as HTMLInputElement).name;
    if (n === "address" || n === "area") void askQuote();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (sending || !ok.length) return;
    const missing = !field("name") ? s.needName : field("phone").replace(/\D/g, "").length < 7 ? s.needPhone : channel === "delivery" && !field("address") ? s.needAddress : null;
    if (missing) return err(missing);
    err(null);
    sending = true;
    const send = $<HTMLButtonElement>("[data-send]");
    send.disabled = true;
    send.textContent = s.sending;
    saveContact({ name: field("name"), phone: field("phone"), ...(channel === "delivery" ? { address: field("address"), area: field("area") } : { address: contact.address, area: contact.area }) });
    const r = await post<{ number: string; total: number; paymentId?: string; checkoutUrl?: string; embed?: { provider: string; publicKey: string; clientSecret: string } }>(`/m/${ctx.token}/order`, body());
    if (!r.ok) {
      sending = false;
      send.disabled = false;
      send.textContent = paying === "apple_pay" ? "\uF8FFPay" : paying !== "cash" ? s.toPay : s.place;
      return err(r.error ?? s.failed);
    }
    // Paying online: in our own checkout with Paymob's fields, or on the payment page where there are
    // none (the test page on staging). The Order stays until the payment is confirmed.
    const { paymentId, checkoutUrl, embed } = r.data;
    if (paymentId && checkoutUrl && embed?.provider === "paymob" && paying !== "cash") return void payHere(ctx, { paymentId, checkoutUrl, total: r.data.total, method: paying, embed });
    if (checkoutUrl) return location.assign(checkoutUrl);
    ctx.placed();
    const total = fmt(r.data.total);
    showDone(ctx, r.data.number, channel === "pickup" ? s.paidPickup(total) : s.paid(total));
  });

  void askQuote();
}

if (typeof window !== "undefined") window.menuCheckout = checkout;
