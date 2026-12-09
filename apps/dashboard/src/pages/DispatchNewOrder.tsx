import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { groupLimits, priceAt, priceLine, type Localized, type MenuSnapshot, type SnapshotProduct } from "@menu/core";
import { api, get } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { lang, nm, t, tn } from "../i18n";
import { dateTime, Loading, money, Notice, toPounds, useAction, useLoad } from "../ui";
import { minorOf } from "./dispatchCod";
import type { MapSetup } from "./dispatchBasemap";
import { PinMap, type LatLng } from "./PinMap";
import {
  addLine,
  cardPrice,
  draftProblems,
  emptyDraft,
  fromSaved,
  mapsLink,
  menuSections,
  needsPicks,
  orderBody,
  orderTime,
  parseLocation,
  priceCart,
  repeatOrder,
  zoneFee,
  setNotes,
  setQuantity,
  togglePick,
  type CartLine,
  type DeliveryQuote,
  type CustomerLookup,
  type OrderDraft,
} from "./orderEntry";

const loc = (x: Localized) => (lang() === "ar" ? x.ar || x.en : x.en || x.ar);

/** What the API answers for a taken order. */
interface TakenOrder {
  id: string;
  number: string;
  source: string;
  channel: string;
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentType: string | null;
  scheduledFor: string | null;
  notes: string | null;
  branchName: string;
  customer: { name: string | null; phone: string | null } | null;
  address: { text: string; area: string | null; lat: number | null; lng: number | null; notes: string | null } | null;
  items: { id: string; name: string; quantity: number; unitPrice: number; notes: string | null; options: { name: string }[] }[];
}

/** Choosing a dish's size, choices and extras before it goes on the order. */
function Picker({ menu, product, at, onAdd, onClose }: { menu: MenuSnapshot; product: SnapshotProduct; at: Date; onAdd: (picks: string[], quantity: number) => void; onClose: () => void }) {
  const [picks, setPicks] = useState<string[]>([]);
  const [quantity, setQty] = useState(1);
  const priced = priceLine(product, picks, priceAt(product, at, menu.branch.timezone ?? "Africa/Cairo"));
  return (
    <section className="card stack order-picker" aria-label={loc(product.name)}>
      <div className="page-head">
        <h2>{loc(product.name)}</h2>
        <button type="button" className="ghost" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
      {product.optionGroups
        .filter((g) => g.options.length)
        .map((g) => {
          const { min, max } = groupLimits(g);
          return (
            <fieldset key={g.id} className="stack-sm">
              <legend>
                {loc(g.name)}{" "}
                <span className="muted small">
                  {min > 0 ? t("Required") : t("Optional")}
                  {max !== null && max > 1 ? ` · ${t("Up to {n}", { n: max })}` : ""}
                </span>
              </legend>
              <div className="order-options">
                {g.options.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    className={`chip${picks.includes(o.id) ? " on" : ""}`}
                    disabled={o.availability === "sold_out"}
                    aria-pressed={picks.includes(o.id)}
                    onClick={() => setPicks(togglePick(product, picks, o.id))}
                  >
                    {loc(o.name)}
                    {o.price ? <span className="muted num-inline"> {g.kind === "size" ? money(o.price) : `+${toPounds(o.price)}`}</span> : null}
                    {o.availability === "sold_out" ? <span className="muted"> · {t("Sold out")}</span> : null}
                  </button>
                ))}
              </div>
            </fieldset>
          );
        })}
      <div className="row-end inline">
        <span className="segmented" role="group" aria-label={t("Quantity")}>
          <button type="button" onClick={() => setQty(Math.max(1, quantity - 1))} aria-label={t("One less")}>
            −
          </button>
          <button type="button" className="on num-inline" tabIndex={-1}>
            {quantity}
          </button>
          <button type="button" onClick={() => setQty(Math.min(99, quantity + 1))} aria-label={t("One more")}>
            +
          </button>
        </span>
        <button type="button" className="primary" disabled={!priced.line} onClick={() => onAdd(picks, quantity)}>
          {priced.line ? t("Add · {amount}", { amount: money(priced.line.unitPrice * quantity) }) : t("Choose the required options")}
        </button>
      </div>
    </section>
  );
}

/** The customer: phone first, so a regular's name, saved addresses and last orders fill in. */
function CustomerSection({ draft, set, lookup, onLookup, onRepeat, canLookup, branchId, maps }: {
  draft: OrderDraft;
  set: (d: Partial<OrderDraft>) => void;
  lookup: CustomerLookup | null;
  onLookup: () => void;
  onRepeat: (o: CustomerLookup["orders"][number]) => void;
  canLookup: boolean;
  branchId: string;
  maps: MapSetup & { branch: LatLng | null } | null;
}) {
  return (
    <section className="card stack" aria-label={t("Customer")}>
      <h2>{t("Customer")}</h2>
      <div className="grid-2">
        <label>
          {t("Phone")}
          <input type="tel" inputMode="tel" dir="ltr" value={draft.phone} onChange={(e) => set({ phone: e.target.value })} onBlur={() => canLookup && onLookup()} placeholder="01xxxxxxxxx" required autoFocus />
        </label>
        <label>
          {t("Name")}
          <input value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={200} />
        </label>
      </div>
      {lookup && (
        <div className="stack-sm">
          {lookup.customer ? (
            <p className="small">
              <strong>{lookup.customer.name || t("Returning customer")}</strong> <span className="muted">· {tn(lookup.orderCount, "{n} order before", "{n} orders before")}</span>
            </p>
          ) : (
            <p className="small muted">{t("New customer")}</p>
          )}
          {draft.channel === "delivery" && lookup.addresses.length > 0 && (
            <div className="order-options" role="group" aria-label={t("Saved addresses")}>
              {lookup.addresses.map((a) => (
                <button key={a.id} type="button" className={`chip${draft.address === a.text ? " on" : ""}`} onClick={() => set(fromSaved(a))}>
                  {a.text}
                </button>
              ))}
            </div>
          )}
          {lookup.orders.length > 0 && (
            <ul className="order-history small">
              {lookup.orders.slice(0, 3).map((o) => (
                <li key={o.id}>
                  <span className="num-inline">{dateTime(o.placedAt)}</span> · {o.items.map((i) => `${i.quantity}× ${i.name}`).join(lang() === "ar" ? "، " : ", ")} · <span className="num-inline">{money(o.total)}</span>{" "}
                  <button type="button" className="link" onClick={() => onRepeat(o)}>
                    {t("Repeat")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {draft.channel === "delivery" && (
        <div className="grid-2">
          <label className="span-2">
            {t("Address")}
            <textarea rows={2} value={draft.address} onChange={(e) => set({ address: e.target.value })} maxLength={500} required />
          </label>
          <label>
            {t("Area")}
            <input value={draft.area} onChange={(e) => set({ area: e.target.value })} maxLength={200} />
          </label>
          <label>
            {t("Directions for the driver")}
            <input value={draft.addressNotes} onChange={(e) => set({ addressNotes: e.target.value })} maxLength={500} placeholder={t("Floor, apartment, landmark")} />
          </label>
          <AddressPin draft={draft} set={set} branchId={branchId} maps={maps} />
        </div>
      )}
    </section>
  );
}

/**
 * Where the door is, for the driver, travel times and the delivery fee: search the typed address,
 * paste the location the customer shared on WhatsApp, or place the pin on the map.
 */
function AddressPin({ draft, set, branchId, maps }: { draft: OrderDraft; set: (d: Partial<OrderDraft>) => void; branchId: string; maps: (MapSetup & { branch: LatLng | null }) | null }) {
  const [shared, setShared] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const search = useAction();
  // Bumped on every pin change, so a search that answers after the pin moved doesn't move it back.
  const moves = useRef(0);
  const pin = (p: LatLng | null) => {
    moves.current++;
    set({ pin: p });
  };

  // The address as typed now, so a search that answers after staff edited it doesn't pin the old text.
  const typed = [draft.address.trim(), draft.area.trim()].filter(Boolean).join(", ");
  const latestTyped = useRef(typed);
  latestTyped.current = typed;

  const find = async () => {
    setNote(null);
    const asked = moves.current;
    const text = typed;
    const r = await search.run(() => api<{ result: { lat: number; lng: number; address: string } | null }>("POST", `/dispatch/branches/${branchId}/geocode`, { address: text, region: "eg", language: lang() }));
    if (!r || moves.current !== asked || latestTyped.current !== text) return;
    if (!r.result) return setNote(t("No match for that address. Ask the customer to share their location on WhatsApp, or place the pin on the map."));
    pin({ lat: r.result.lat, lng: r.result.lng });
    setNote(t("Found {address}. Check the pin is on the customer's building and drag it if not.", { address: r.result.address }));
  };

  const paste = (v: string) => {
    setShared(v);
    if (!v.trim()) return setNote(null);
    const p = parseLocation(v);
    if (p) {
      pin(p);
      setShared("");
      setNote(t("Pinned from the shared location."));
    } else {
      setNote(/goo\.gl|maps\.app/.test(v) ? t("That short link hides the location. Open it, then copy the coordinates or the full link from the address bar.") : t("No location in that. Paste a Google or Apple Maps link, or coordinates like 31.2156, 29.9553."));
    }
  };

  return (
    <div className="span-2 stack order-pin">
      <div className="order-pin-row">
        <label className="grow">
          {t("Shared location")}
          <input dir="ltr" value={shared} onChange={(e) => paste(e.target.value)} placeholder={t("Paste a maps link or coordinates")} />
        </label>
        {maps && (
          <button type="button" className="ghost" disabled={search.busy || !draft.address.trim()} onClick={find}>
            {t("Find on map")}
          </button>
        )}
      </div>
      <Notice kind="error">{search.error}</Notice>
      {note && <p className="muted small">{note}</p>}
      {maps?.browserKey && <PinMap token={maps.browserKey} pin={draft.pin} onPin={pin} start={maps.branch ?? undefined} label={t("Map: click to place the customer's pin")} height={240} />}
      <p className="small">
        {draft.pin ? (
          <>
            <span className="pill ok order-pill">{t("Pinned")}</span>{" "}
            <a href={mapsLink(draft.pin)} target="_blank" rel="noreferrer" dir="ltr" className="num-inline">
              {draft.pin.lat}, {draft.pin.lng}
            </a>{" "}
            <button type="button" className="link" onClick={() => (pin(null), setNote(null))}>
              {t("Remove pin")}
            </button>
          </>
        ) : (
          <span className="muted">{t("No pin yet. The driver gets the address text only.")}</span>
        )}
      </p>
    </div>
  );
}

/** What staff see once the order is in: the number to type into Foodics, and a slip to print. */
function Taken({ order, onNext, branchId }: { order: TakenOrder; onNext: () => void; branchId: string }) {
  return (
    <div className="stack order-taken">
      <Notice kind="success">{t("Order taken. Enter it in Foodics with this number.")}</Notice>
      <section className="card stack print-area" aria-label={t("Order slip")}>
        <p className="order-number num-inline" dir="ltr">
          {order.number}
        </p>
        <p className="muted small">
          {order.branchName} · {t(order.source === "whatsapp" ? "WhatsApp" : "Phone|order-source")} · {t(order.channel === "delivery" ? "Delivery" : "Pickup")}
          {order.scheduledFor ? ` · ${t("For {time}", { time: dateTime(order.scheduledFor) })}` : ` · ${t("As soon as possible")}`}
        </p>
        {order.customer && (
          <p>
            <strong>{order.customer.name || t("Customer")}</strong>{" "}
            <span dir="ltr" className="num-inline">
              {order.customer.phone}
            </span>
          </p>
        )}
        {order.address && (
          <p>
            {order.address.text}
            {order.address.area ? ` · ${order.address.area}` : ""}
            {order.address.notes ? <span className="block muted small">{order.address.notes}</span> : null}
            {order.address.lat != null && order.address.lng != null ? (
              <a className="block small no-print" href={mapsLink({ lat: order.address.lat, lng: order.address.lng })} target="_blank" rel="noreferrer">
                {t("Open the pin in Google Maps")}
              </a>
            ) : null}
          </p>
        )}
        <table className="table order-lines">
          <tbody>
            {order.items.map((i) => (
              <tr key={i.id}>
                <td className="num-inline">{i.quantity}×</td>
                <td>
                  {i.name}
                  {i.options.length > 0 && <span className="block muted small">{i.options.map((o) => o.name).join(lang() === "ar" ? "، " : ", ")}</span>}
                  {i.notes && <span className="block small">{i.notes}</span>}
                </td>
                <td className="num">{money(i.unitPrice * i.quantity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="order-totals num-inline">
          <dt>{t("Subtotal")}</dt>
          <dd>{money(order.subtotal)}</dd>
          {order.channel === "delivery" && (
            <>
              <dt>{t("Delivery fee")}</dt>
              <dd>{money(order.deliveryFee)}</dd>
            </>
          )}
          <dt className="strong">{t("Total")}</dt>
          <dd className="strong">{money(order.total)}</dd>
          <dt>{t("Payment")}</dt>
          <dd>{t(order.paymentType === "card" ? "Card on delivery" : "Cash on delivery")}</dd>
        </dl>
        {order.notes && <p className="small">{order.notes}</p>}
      </section>
      <div className="row-end inline no-print">
        <Link className="button ghost" to={`/branches/${branchId}`}>
          {t("Back to live")}
        </Link>
        <button type="button" className="ghost" onClick={() => window.print()}>
          {t("Print slip")}
        </button>
        <button type="button" className="primary" onClick={onNext}>
          {t("New order")}
        </button>
      </div>
    </div>
  );
}

/**
 * New order (Mabroom delivery, Milestone 1): staff take a phone or WhatsApp order. Prices come from
 * the branch's live menu, the same way the server prices it; a delivery order goes straight to the
 * live queue for a driver.
 */
export function DispatchNewOrder() {
  const { branchId = "" } = useParams();
  // A fresh screen per branch: the cart, customer and menu of one branch never carry over to another.
  return <NewOrder key={branchId} branchId={branchId} />;
}

function NewOrder({ branchId }: { branchId: string }) {
  const { branches } = useOrg();
  const { can } = useSession();
  const branch = branches.find((b) => b.id === branchId);
  const { data: menu, error } = useLoad(() => get<MenuSnapshot>(`/orders/menu/${branchId}`), [branchId]);
  // The street map and address search come with Crumb Dispatch; without them staff can still paste a location.
  const { data: maps } = useLoad(() => get<MapSetup & { branch: LatLng | null }>(`/dispatch/branches/${branchId}/map`).catch(() => null), [branchId]);
  const [draft, setDraft] = useState<OrderDraft>(emptyDraft);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [lookup, setLookup] = useState<CustomerLookup | null>(null);
  const [looked, setLooked] = useState("");
  const [search, setSearch] = useState("");
  const [section, setSection] = useState("");
  const [picking, setPicking] = useState<SnapshotProduct | null>(null);
  const [fee, setFee] = useState("");
  const [skipped, setSkipped] = useState<string[]>([]);
  const [taken, setTaken] = useState<TakenOrder | null>(null);
  const action = useAction();
  const set = (d: Partial<OrderDraft>) => setDraft((x) => ({ ...x, ...d }));

  // The zone's fee and minimum for the pinned address, asked again as the pin or basket changes.
  const [quote, setQuote] = useState<DeliveryQuote | null>(null);
  const subtotalNow = menu ? priceCart(menu, cart, orderTime(draft)).subtotal : 0;
  const pinKey = draft.channel === "delivery" && draft.pin ? `${draft.pin.lat},${draft.pin.lng}` : "";
  useEffect(() => {
    if (!pinKey) return setQuote(null);
    let gone = false;
    const timer = setTimeout(() => {
      const [lat, lng] = pinKey.split(",");
      get<DeliveryQuote>(`/dispatch/delivery-quote?branchId=${encodeURIComponent(branchId)}&lat=${lat}&lng=${lng}&subtotal=${subtotalNow}`)
        .then((q) => !gone && setQuote(q))
        .catch(() => !gone && setQuote(null));
    }, 300);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [branchId, pinKey, subtotalNow]);

  const at = orderTime(draft);
  const minute = Math.floor(at.getTime() / 60_000);
  const allSections = useMemo(() => (menu ? menuSections(menu, at, "") : []), [menu, minute]); // eslint-disable-line react-hooks/exhaustive-deps
  const found = useMemo(() => (menu ? menuSections(menu, at, search) : []), [menu, search, minute]); // eslint-disable-line react-hooks/exhaustive-deps
  // A search looks through the whole menu; otherwise one section at a time keeps a long menu short.
  const sections = search.trim() ? found : found.filter((s) => s.id === (section || allSections[0]?.id));

  if (!can("orders.take")) return <Notice>{t("Your account can't take orders yet. Ask a manager to give you the right to take phone and WhatsApp orders.")}</Notice>;
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!menu) return <Loading />;

  const reset = () => {
    setDraft(emptyDraft());
    setCart([]);
    setLookup(null);
    setLooked("");
    setFee("");
    setSkipped([]);
    setTaken(null);
    action.setError(null);
  };
  if (taken) return <Taken order={taken} branchId={branchId} onNext={reset} />;

  const findCustomer = async () => {
    const phone = draft.phone.trim();
    if (phone.replace(/\D/g, "").length < 8 || phone === looked) return;
    setLooked(phone);
    try {
      const r = await get<CustomerLookup>(`/customers/lookup?phone=${encodeURIComponent(phone)}`);
      setLookup(r);
      if (r.customer?.name && !draft.name.trim()) set({ name: r.customer.name });
      const last = r.addresses[0];
      if (last && !draft.address.trim()) set(fromSaved(last));
    } catch {
      setLookup(null);
    }
  };

  const priced = priceCart(menu, cart, at);
  const zone = zoneFee(draft.channel === "delivery" ? quote : null, draft.deliveryFee);
  const deliveryFee = draft.channel === "delivery" ? zone.fee : 0;
  const missing = draftProblems(draft, cart);
  const blocked = priced.lines.some((l) => l.problems.length) || !!zone.problem;

  const submit = async () => {
    const order = await action.run(() => api<TakenOrder>("POST", "/orders", orderBody(branchId, { ...draft, deliveryFee: zone.fee }, cart)));
    if (order) setTaken(order);
  };

  return (
    <div className="stack order-entry">
      <div className="page-head">
        <div>
          <h1>{t("New order")}</h1>
          <p className="muted">{t("A phone or WhatsApp order at {branch}. Prices are the branch's live menu prices.", { branch: nm(branch) })}</p>
        </div>
        <div className="inline">
          <span className="segmented" role="group" aria-label={t("Order from")}>
            {(["phone", "whatsapp"] as const).map((s) => (
              <button key={s} type="button" className={draft.source === s ? "on" : ""} aria-pressed={draft.source === s} onClick={() => set({ source: s })}>
                {t(s === "phone" ? "Phone|order-source" : "WhatsApp")}
              </button>
            ))}
          </span>
          <span className="segmented" role="group" aria-label={t("Delivery or pickup")}>
            {(["delivery", "pickup"] as const).map((c) => (
              <button key={c} type="button" className={draft.channel === c ? "on" : ""} aria-pressed={draft.channel === c} onClick={() => set({ channel: c })}>
                {t(c === "delivery" ? "Delivery" : "Pickup")}
              </button>
            ))}
          </span>
        </div>
      </div>

      <div className="order-entry-grid">
        <div className="stack">
          <CustomerSection
            draft={draft}
            set={set}
            lookup={lookup}
            canLookup={can("customers.view")}
            branchId={branchId}
            maps={maps ?? null}
            onLookup={() => void findCustomer()}
            onRepeat={(o) => {
              const r = repeatOrder(menu, o);
              setCart(r.cart);
              setSkipped(r.skipped);
            }}
          />

          <section className="card stack" aria-label={t("Menu")}>
            <div className="page-head">
              <h2>{t("Menu")}</h2>
              <input type="search" className="order-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Search dishes")} aria-label={t("Search dishes")} />
            </div>
            {!search.trim() && allSections.length > 1 && (
              <div className="order-options" role="group" aria-label={t("Menu sections")}>
                {allSections.map((s) => (
                  <button key={s.id} type="button" className={`chip${(section || allSections[0]?.id) === s.id ? " on" : ""}`} aria-pressed={(section || allSections[0]?.id) === s.id} onClick={() => setSection(s.id)}>
                    {loc(s.name)}
                  </button>
                ))}
              </div>
            )}
            {picking && (
              <Picker
                key={picking.id}
                menu={menu}
                product={picking}
                at={at}
                onClose={() => setPicking(null)}
                onAdd={(picks, quantity) => {
                  setCart((c) => addLine(c, picking.id, picks, quantity));
                  setPicking(null);
                }}
              />
            )}
            {!sections.length && <p className="muted">{search ? t("No dishes match.") : t("Nothing on the menu at that time.")}</p>}
            {sections.map((s) => (
              <div key={s.id} className="stack-sm">
                <h3 className="eyebrow">{loc(s.name)}</h3>
                <div className="order-dishes">
                  {s.products.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="order-dish"
                      disabled={p.availability === "sold_out"}
                      onClick={() => (needsPicks(p) ? setPicking(p) : setCart((c) => addLine(c, p.id, [])))}
                    >
                      <span>{loc(p.name)}</span>
                      <span className="muted small num-inline">{p.availability === "sold_out" ? t("Sold out") : money(cardPrice(menu, p, at))}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
        </div>

        <aside className="card stack order-cart" aria-label={t("Order|cart")}>
          <h2>{t("Order|cart")}</h2>
          {skipped.length > 0 && <Notice kind="warning">{t("Left out, no longer on the menu: {items}", { items: skipped.join(lang() === "ar" ? "، " : ", ") })}</Notice>}
          {!cart.length ? (
            <p className="muted">{t("Tap dishes on the menu to add them.")}</p>
          ) : (
            <ul className="order-cart-lines">
              {priced.lines.map((l) => (
                <li key={l.key} className="stack-sm">
                  <div className="row-between">
                    <strong>{loc(l.name)}</strong>
                    <span className="num-inline">{l.unitPrice == null ? "—" : money(l.lineTotal)}</span>
                  </div>
                  {l.optionNames.length > 0 && <span className="muted small">{l.optionNames.map(loc).join(lang() === "ar" ? "، " : ", ")}</span>}
                  {l.problems.length > 0 && <span className="small tone-danger">{t("Can't be sold as chosen right now. Remove it or choose again.")}</span>}
                  <div className="row-between">
                    <span className="segmented" role="group" aria-label={t("Quantity")}>
                      <button type="button" onClick={() => setCart((c) => setQuantity(c, l.key, l.quantity - 1))} aria-label={l.quantity === 1 ? t("Remove") : t("One less")}>
                        −
                      </button>
                      <button type="button" className="on num-inline" tabIndex={-1}>
                        {l.quantity}
                      </button>
                      <button type="button" onClick={() => setCart((c) => setQuantity(c, l.key, l.quantity + 1))} aria-label={t("One more")}>
                        +
                      </button>
                    </span>
                    <input className="order-line-note" value={l.notes} onChange={(e) => setCart((c) => setNotes(c, l.key, e.target.value))} placeholder={t("Note for the kitchen")} maxLength={300} aria-label={t("Note for the kitchen")} />
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="grid-2">
            {draft.channel === "delivery" && zone.fromZone && quote?.zone && (
              <p className="small">
                {t("Delivery fee (EGP)")}
                <strong className="block num-inline">{money(zone.fee)}</strong>
                <span className="muted">
                  {t("Zone {zone}", { zone: lang() === "ar" ? quote.zone.nameAr || quote.zone.nameEn : quote.zone.nameEn })}
                  {quote.freeOver != null && zone.fee > 0 ? ` · ${t("Free from {amount}", { amount: money(quote.freeOver) })}` : ""}
                </span>
              </p>
            )}
            {draft.channel === "delivery" && !zone.fromZone && (
              <label>
                {t("Delivery fee (EGP)")}
                <input
                  inputMode="decimal"
                  value={fee}
                  onChange={(e) => {
                    setFee(e.target.value);
                    set({ deliveryFee: minorOf(e.target.value) ?? 0 });
                  }}
                  placeholder="0"
                />
              </label>
            )}
            <label>
              {t("Payment")}
              <select value={draft.paymentType} onChange={(e) => set({ paymentType: e.target.value as OrderDraft["paymentType"] })}>
                <option value="cash">{t("Cash on delivery")}</option>
                <option value="card">{t("Card on delivery")}</option>
              </select>
            </label>
            <label>
              {t("When|order-time")}
              <input type="datetime-local" value={draft.scheduledFor} onChange={(e) => set({ scheduledFor: e.target.value })} aria-describedby="order-when-hint" />
              <span id="order-when-hint" className="muted small">
                {draft.scheduledFor ? (
                  <button type="button" className="link" onClick={() => set({ scheduledFor: "" })}>
                    {t("As soon as possible instead")}
                  </button>
                ) : (
                  t("Empty means as soon as possible")
                )}
              </span>
            </label>
            <label className="span-2">
              {t("Order notes")}
              <input value={draft.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={1000} />
            </label>
          </div>

          <dl className="order-totals num-inline">
            <dt>{t("Subtotal")}</dt>
            <dd>{money(priced.subtotal)}</dd>
            {draft.channel === "delivery" && (
              <>
                <dt>{t("Delivery fee")}</dt>
                <dd>{money(deliveryFee)}</dd>
              </>
            )}
            <dt className="strong">{t("Total")}</dt>
            <dd className="strong">{money(priced.subtotal + deliveryFee)}</dd>
          </dl>

          {zone.problem && (
            <Notice kind="warning">
              {t(zone.problem.text, Object.fromEntries(Object.entries(zone.problem.values ?? {}).map(([k, v]) => [k, typeof v === "number" ? money(v) : v])))}
            </Notice>
          )}
          {action.error && <Notice kind="error">{action.error}</Notice>}
          {missing.length > 0 && <p className="small muted">{missing.map((m) => t(m)).join(" · ")}</p>}
          <button type="button" className="primary" disabled={action.busy || missing.length > 0 || blocked} onClick={() => void submit()}>
            {action.busy ? t("Sending…") : t("Take order · {amount}", { amount: money(priced.subtotal + deliveryFee) })}
          </button>
        </aside>
      </div>
    </div>
  );
}
