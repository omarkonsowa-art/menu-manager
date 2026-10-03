import { useMemo, useState } from "react";
import { useParams } from "react-router";
import { api, get, type BranchProduct } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Bilingual, Loading, Notice, money, parsePounds, toPounds, useLoad } from "../ui";

type Filter = "all" | "on" | "sold_out" | "hidden" | "off" | "override";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "on", label: "On the menu" },
  { key: "sold_out", label: "Sold out" },
  { key: "hidden", label: "Hidden" },
  { key: "override", label: "Branch price" },
  { key: "off", label: "Not sold here" },
];

/**
 * One branch's menu: which master dishes it sells, its own prices, and what is sold out.
 * Sold-out changes by people who may publish them go live straight away; everything else waits
 * for "Preview and publish".
 */
export function BranchMenu() {
  const { branchId } = useParams();
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === branchId);
  const { can } = useSession();
  const { data, error, setData } = useLoad(() => get<BranchProduct[]>(`/branches/${branchId}/products`), [branchId]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data ?? []).filter((p) => {
      if (q && !`${p.name.en} ${p.name.ar}`.toLowerCase().includes(q)) return false;
      if (filter === "on") return p.active && p.availability !== "hidden";
      if (filter === "sold_out") return p.availability === "sold_out";
      if (filter === "hidden") return p.availability === "hidden";
      if (filter === "off") return !p.active;
      if (filter === "override") return p.priceOverride !== null || Object.keys(p.optionPriceOverrides).length > 0;
      return true;
    });
  }, [data, query, filter]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading what="the branch menu" />;

  const counts = {
    on: data.filter((p) => p.active && p.availability !== "hidden").length,
    soldOut: data.filter((p) => p.availability === "sold_out").length,
  };

  const update = async (p: BranchProduct, body: Record<string, unknown>, describe: (live: boolean) => string) => {
    setMessage(null);
    try {
      const res = await api<{ publishedAvailability: string | null; availability?: BranchProduct["availability"]; priceOverride?: number | null }>("PUT", `/branches/${branchId}/products/${p.id}`, body);
      const active = body.active !== false;
      setData((list) =>
        (list ?? []).map((x) =>
          x.id === p.id
            ? {
                ...x,
                active,
                availability: active ? (res.availability ?? x.availability ?? "available") : null,
                priceOverride: active ? (res.priceOverride !== undefined ? res.priceOverride : x.priceOverride) : null,
                effectivePrice: active ? ((res.priceOverride !== undefined ? res.priceOverride : x.priceOverride) ?? x.price) : x.price,
              }
            : x,
        ),
      );
      setMessage({ kind: "success", text: describe(!!res.publishedAvailability) });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const setAvailability = (p: BranchProduct, availability: "available" | "sold_out" | "hidden") =>
    update(p, { availability }, (live) => {
      const what = availability === "sold_out" ? "marked sold out" : availability === "hidden" ? "hidden" : "back on the menu";
      return live ? `"${p.name.en}" is ${what}. Guests see it now.` : `"${p.name.en}" is ${what} in the draft. It goes live at the next publish.`;
    });

  const setOverride = async (p: BranchProduct, text: string) => {
    const price = parsePounds(text);
    if (price === undefined) return setMessage({ kind: "error", text: "Type the price as a number, for example 270 or 270.50." });
    if (price === p.priceOverride) return;
    await update(p, { priceOverride: price }, () =>
      price === null ? `"${p.name.en}" uses the master price again in the draft.` : `"${p.name.en}" costs ${money(price)} at this branch in the draft. Publish to show it.`,
    );
  };

  const setOptionOverride = async (p: BranchProduct, optionId: string, text: string) => {
    const price = parsePounds(text);
    if (price === undefined) return setMessage({ kind: "error", text: "Type the price as a number, for example 270 or 270.50." });
    if (price === (p.optionPriceOverrides[optionId] ?? null)) return;
    try {
      await api("PUT", `/branches/${branchId}/options/${optionId}/price`, { price });
      setData((list) =>
        (list ?? []).map((x) => {
          if (x.id !== p.id) return x;
          const next = { ...x.optionPriceOverrides };
          if (price === null) delete next[optionId];
          else next[optionId] = price;
          return { ...x, optionPriceOverrides: next };
        }),
      );
      setMessage({ kind: "success", text: "Option price saved to the draft. Publish to show it." });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const setOptionAvailability = async (p: BranchProduct, o: { id: string; name: { en: string } }, availability: "available" | "sold_out" | "hidden") => {
    setMessage(null);
    try {
      const res = await api<{ publishedAvailability: string | null }>("PUT", `/branches/${branchId}/options/${o.id}/availability`, { availability });
      setData((list) =>
        (list ?? []).map((x) => {
          if (x.id !== p.id) return x;
          const next = { ...x.optionAvailability };
          if (availability === "available") delete next[o.id];
          else next[o.id] = availability;
          return { ...x, optionAvailability: next };
        }),
      );
      const what = availability === "sold_out" ? "marked sold out" : availability === "hidden" ? "hidden" : "back on the menu";
      setMessage({ kind: "success", text: res.publishedAvailability ? `"${p.name.en}, ${o.name.en}" is ${what}. Guests see it now.` : `"${p.name.en}, ${o.name.en}" is ${what} in the draft. It goes live at the next publish.` });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const mayAvailability = can("availability.publish") || can("availability.submit");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dishes, prices and sold out</h1>
          <p className="muted">
            {branch?.nameEn}: {counts.on} dishes on the menu, {counts.soldOut} sold out.
            {can("availability.publish") ? " Sold-out changes go live immediately. " : " "}
            Price and menu changes wait for Preview and publish.
          </p>
        </div>
      </div>
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      <div className="toolbar">
        <input type="search" placeholder="Search dishes" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search dishes" />
        <div className="chips" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.key} className={`chip${filter === f.key ? " on" : ""}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {f.label}
            </button>
          ))}
        </div>
      </div>
      <ul className="dish-list">
        {rows.length === 0 && <li className="muted">No dishes match.</li>}
        {rows.map((p) => {
          const sizeGroup = p.optionGroups.find((g) => g.kind === "size");
          const hasOptions = p.optionGroups.some((g) => g.options.length);
          const optionsOut = Object.keys(p.optionAvailability ?? {}).length;
          return (
            <li key={p.id} className={`dish-row${!p.active ? " off" : ""}${p.availability === "sold_out" ? " sold" : ""}`}>
              <div className="dish-main">
                <Bilingual en={p.name.en} ar={p.name.ar} />
                <small className="muted">
                  Master {sizeGroup ? `from ${money(Math.min(...sizeGroup.options.map((o) => o.price)))}` : money(p.price)}
                  {p.priceOverride !== null && <> · <strong>branch {money(p.priceOverride)}</strong></>}
                  {optionsOut > 0 && <> · {optionsOut} {optionsOut === 1 ? "option" : "options"} sold out or hidden</>}
                </small>
              </div>
              <div className="dish-controls">
                {!p.active ? (
                  can("branch.assign") ? (
                    <button className="ghost" onClick={() => update(p, { active: true }, () => `"${p.name.en}" added to this branch's draft menu.`)}>
                      Sell here
                    </button>
                  ) : (
                    <span className="muted">Not sold here</span>
                  )
                ) : (
                  <>
                    {!sizeGroup && can("branch.price.edit") && (
                      <label className="price-input">
                        <span className="sr-only">Branch price for {p.name.en}</span>
                        <input
                          inputMode="decimal"
                          placeholder={toPounds(p.price) || "Price"}
                          defaultValue={toPounds(p.priceOverride)}
                          key={`${p.id}:${p.priceOverride}`}
                          onBlur={(e) => void setOverride(p, e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                          title="Leave empty to use the master price"
                        />
                      </label>
                    )}
                    {hasOptions && (can("branch.price.edit") || mayAvailability) && (
                      <button className="ghost" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
                        Sizes and extras
                      </button>
                    )}
                    {mayAvailability ? (
                      <div className="segmented" role="group" aria-label={`Availability of ${p.name.en}`}>
                        {(["available", "sold_out", "hidden"] as const).map((a) => (
                          <button key={a} className={p.availability === a ? "on" : ""} aria-pressed={p.availability === a} onClick={() => p.availability !== a && void setAvailability(p, a)}>
                            {a === "available" ? "Available" : a === "sold_out" ? "Sold out" : "Hidden"}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="pill">{p.availability === "sold_out" ? "Sold out" : p.availability === "hidden" ? "Hidden" : "Available"}</span>
                    )}
                    {can("branch.assign") && (
                      <button className="ghost danger" onClick={() => update(p, { active: false }, () => `"${p.name.en}" removed from this branch's draft menu.`)}>
                        Stop selling
                      </button>
                    )}
                  </>
                )}
              </div>
              {open === p.id && hasOptions && (
                <div className="sizes">
                  {p.optionGroups.map((g) =>
                    g.options.map((o) => {
                      const state = p.optionAvailability?.[o.id] ?? "available";
                      return (
                        <div key={o.id} className="option-state">
                          <span>
                            <small className="muted">{g.name.en} · </small>
                            {o.name.en} <small className="muted">master {money(o.price)}</small>
                          </span>
                          {can("branch.price.edit") && (
                            <label className="price-input">
                              <span className="sr-only">Branch price for {g.name.en} {o.name.en}</span>
                              <input
                                inputMode="decimal"
                                placeholder={toPounds(o.price)}
                                defaultValue={toPounds(p.optionPriceOverrides[o.id])}
                                key={`${o.id}:${p.optionPriceOverrides[o.id] ?? ""}`}
                                onBlur={(e) => void setOptionOverride(p, o.id, e.target.value)}
                                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                                title="Leave empty to use the master price"
                              />
                            </label>
                          )}
                          {mayAvailability ? (
                            <div className="segmented" role="group" aria-label={`Availability of ${o.name.en}`}>
                              {(["available", "sold_out", "hidden"] as const).map((a) => (
                                <button key={a} className={state === a ? "on" : ""} aria-pressed={state === a} onClick={() => state !== a && void setOptionAvailability(p, o, a)}>
                                  {a === "available" ? "Available" : a === "sold_out" ? "Sold out" : "Hidden"}
                                </button>
                              ))}
                            </div>
                          ) : (
                            state !== "available" && <span className="pill">{state === "sold_out" ? "Sold out" : "Hidden"}</span>
                          )}
                        </div>
                      );
                    }),
                  )}
                  <small className="muted" style={{ gridColumn: "1 / -1" }}>Leave a price empty to use the master price. A sold-out option stays on the menu greyed out; a hidden one is left off.</small>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
