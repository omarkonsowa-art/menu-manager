import { useMemo, useState } from "react";
import { api, get, type Catalog, type PosAcceptResult, type PosImportJob, type PosTarget } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { PublishLink } from "../PublishLink";
import { Select } from "../Select";
import { Notice, money, useAction, useLoad } from "../ui";
import { nm, t, tn } from "../i18n";

type Item = PosImportJob["preview"]["items"][number];

/** Sales channels a price list can be for. Delivery channels keep their own prices, never shown to guests. */
const CHANNELS: Record<string, string> = {
  dine_in: "Dine-in (guest menu)",
  talabat: "Talabat",
  breadfast: "Breadfast",
  careem: "Careem",
  mrsool: "Mrsool",
};
const NOT_ON_MENU = "";
const enc = (x: PosTarget) => (x.optionId ? `${x.productId}/${x.optionId}` : x.productId);
const dec = (v: string): PosTarget | null => {
  if (!v) return null;
  const [productId, optionId] = v.split("/");
  return optionId ? { productId: productId!, optionId } : { productId: productId! };
};

/** "EGP 75" or "EGP 75 – 80" across the branches' dine-in prices. */
function priceRange(it: Item) {
  const all = Object.values(it.prices.dine_in ?? {});
  if (!all.length) return "—";
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  return lo === hi ? money(lo) : `${money(lo)} – ${money(hi)}`;
}

/**
 * Review of a POS menu file (Deyafa or Foodics): which branch and channel each price list is for, which POS item
 * is which dish, and the choices to add. Accepting writes the POS prices into the draft.
 */
export function PosImport({ brandId, job: initial, onDone, onDiscard }: { brandId: string; job: PosImportJob; onDone: (r: PosAcceptResult) => void; onDiscard: () => void }) {
  const { branches, brands } = useOrg();
  const { can } = useSession();
  const [job, setJob] = useState(initial);
  const [links, setLinks] = useState<Record<string, PosTarget | null>>({});
  const [skipGroups, setSkipGroups] = useState<Set<string>>(new Set());
  const { busy, error, run } = useAction();
  const catalog = useLoad(() => get<Catalog>(`/brands/${brandId}/catalog`), [brandId]);
  const p = job.preview;

  const label = useMemo(() => {
    const products = new Map((catalog.data?.products ?? []).map((d) => [d.id, d]));
    return (x: PosTarget) => {
      const d = products.get(x.productId);
      if (!d) return "…";
      const o = x.optionId ? d.optionGroups.flatMap((g) => g.options).find((o) => o.id === x.optionId) : null;
      const name = (l: { en: string; ar: string }) => nm({ nameEn: l.en, nameAr: l.ar });
      return o ? `${name(d.name)} · ${name(o.name)}` : name(d.name);
    };
  }, [catalog.data]);
  /** Both languages of a dish (and option) name, so the picker's search finds it by the Arabic POS name too. */
  const both = useMemo(() => {
    const products = new Map((catalog.data?.products ?? []).map((d) => [d.id, d]));
    return (x: PosTarget) => {
      const d = products.get(x.productId);
      if (!d) return "";
      const o = x.optionId ? d.optionGroups.flatMap((g) => g.options).find((o) => o.id === x.optionId) : null;
      return [d.name.en, d.name.ar, o?.name.en ?? "", o?.name.ar ?? ""].join(" ");
    };
  }, [catalog.data]);

  const chosen = (it: Item) => (it.code in links ? links[it.code]! : it.match);
  const suggested = p.items.filter((i) => i.match?.how === "suggested");
  const unmatched = p.items.filter((i) => !i.match);
  const confident = p.items.filter((i) => i.match && i.match.how !== "suggested");
  const groupKey = (g: PosImportJob["preview"]["newGroups"][number]) => `${g.itemCode}:${g.categoryCode}`;

  const remap = async (listId: string, change: { branchId?: string | null; channel?: string }) => {
    const l = p.lists.find((x) => x.listId === listId)!;
    const next = await run(() =>
      api<PosImportJob>("PUT", `/imports/${job.id}/pos-lists`, {
        lists: [
          {
            listId,
            branchId: change.branchId !== undefined ? change.branchId : l.branchId,
            channel: change.channel ?? l.channel,
          },
        ],
      }),
    );
    if (next) setJob(next);
  };

  const accept = async () => {
    const groups = p.newGroups.map(groupKey).filter((k) => !skipGroups.has(k));
    const r = await run(() =>
      api<PosAcceptResult>("POST", `/imports/${job.id}/accept`, {
        links,
        groups,
      }),
    );
    if (r) onDone(r);
  };

  const dishChoices = (it: Item) => (
    <>
      <option value={NOT_ON_MENU}>{t("Not on our menu")}</option>
      {it.suggestions.length > 0 && (
        <optgroup label={t("Closest names")}>
          {it.suggestions.map((s) => (
            <option key={enc(s)} value={enc(s)} data-search={both(s)}>
              {label(s)}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label={t("All dishes")}>
        {(catalog.data?.products ?? []).flatMap((d) => [
          <option key={d.id} value={d.id} data-search={both({ productId: d.id })}>
            {label({ productId: d.id })}
          </option>,
          ...d.optionGroups.flatMap((g) =>
            g.options.map((o) => (
              <option key={o.id} value={`${d.id}/${o.id}`} data-search={both({ productId: d.id, optionId: o.id })}>
                {label({ productId: d.id, optionId: o.id })}
              </option>
            )),
          ),
        ])}
      </optgroup>
    </>
  );

  const foodics = p.provider === "foodics";
  const ours = (l: (typeof p.lists)[number]) => !!l.allBranches || (!!l.branchId && branches.find((x) => x.id === l.branchId)?.brandId === brandId);
  const mine = p.lists.filter(ours);
  const others = p.lists.filter((l) => !ours(l));
  const listTable = (rows: typeof p.lists) => (
    <div className="table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th>{foodics ? t("Foodics price") : t("Deyafa price list")}</th>
            <th>{t("Branch")}</th>
            <th>{t("Channel")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr key={l.listId}>
              <td dir="rtl">{l.name}</td>
              {l.allBranches ? (
                <>
                  <td>{t("All branches")}</td>
                  <td>{t(CHANNELS[l.channel] ?? l.channel)}</td>
                </>
              ) : (
                <>
                  <td>
                    <Select value={l.branchId ?? ""} disabled={busy} onChange={(e) => void remap(l.listId, { branchId: e.target.value || null })} aria-label={t("Branch")}>
                      <option value="">{t("Not used")}</option>
                      {brands.map((b) => (
                        <optgroup key={b.id} label={nm(b)}>
                          {branches
                            .filter((x) => x.brandId === b.id)
                            .map((x) => (
                              <option key={x.id} value={x.id}>
                                {nm(x)}
                              </option>
                            ))}
                        </optgroup>
                      ))}
                    </Select>
                    {l.branchId && branches.find((x) => x.id === l.branchId)?.brandId !== brandId && <small className="muted"> {brandName(l.branchId)}</small>}
                  </td>
                  <td>
                    <Select value={l.channel} disabled={busy} onChange={(e) => void remap(l.listId, { channel: e.target.value })} aria-label={t("Channel")}>
                      {Object.entries({
                        ...CHANNELS,
                        ...(CHANNELS[l.channel] ? {} : { [l.channel]: l.channel }),
                      }).map(([k, v]) => (
                        <option key={k} value={k}>
                          {t(v)}
                        </option>
                      ))}
                    </Select>
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const brandName = (branchId: string) => nm(brands.find((b) => b.id === branches.find((x) => x.id === branchId)?.brandId));

  return (
    <section className="card stack">
      <h2>{foodics ? t("Foodics products file") : t("Deyafa menu file")}</h2>
      <p className="muted">
        {foodics
          ? t("The price in this file becomes the dish price at every branch, and branch prices that were the same are cleared. Breadfast prices are kept for exporting back to Foodics; guests always see the dine-in price.")
          : t(
              "Prices in this file replace the dish prices: each dish gets the price most branches charge, and branches that charge differently get their own branch price. Talabat and Breadfast prices are kept for exporting back to Deyafa; guests always see the dine-in price.",
            )}
      </p>

      <h3>{t("Price lists")}</h3>
      <p className="muted small">
        {foodics
          ? t("Foodics exports one price for all branches, and products ending in \"- Breadfast\" as the Breadfast price of the same dish.")
          : t("Say which branch and channel each Deyafa price list is for. Lists for other brands' branches are used when importing for that brand.")}
      </p>
      {listTable(mine)}
      {others.length > 0 && (
        <details>
          <summary>{tn(others.length, "{n} other price list (other brands, or not used)", "{n} other price lists (other brands, or not used)")}</summary>
          {listTable(others)}
        </details>
      )}

      <div className="stats">
        <div>
          <strong>{p.stats.items}</strong> {t("POS items for this brand")}
        </div>
        <div>
          <strong>{confident.length}</strong> {t("matched")}
        </div>
        <div>
          <strong>{suggested.length}</strong> {t("to check")}
        </div>
        <div>
          <strong>{unmatched.length}</strong> {t("not on our menu")}
        </div>
      </div>
      {p.stats.lists === 0 && <Notice kind="warning">{t("No price list is assigned to this brand's branches yet, so no prices will change.")}</Notice>}

      {suggested.length > 0 && (
        <>
          <h3>{tn(suggested.length, "Check {n} similar name", "Check {n} similar names")}</h3>
          <p className="muted small">{t("These look like the same dish with a different spelling. Untick any that aren't.")}</p>
          <ul className="plain-list">
            {suggested.map((it) => (
              <li key={it.code}>
                <label className="pos-pick grow">
                  <input
                    type="checkbox"
                    checked={chosen(it) !== null}
                    onChange={(e) =>
                      setLinks((x) => ({
                        ...x,
                        [it.code]: e.target.checked ? it.match : null,
                      }))
                    }
                  />
                  <span dir="rtl">{it.name}</span> <span className="muted">→</span> <strong>{label(it.match!)}</strong>
                </label>
                <small className="muted">{priceRange(it)}</small>
              </li>
            ))}
          </ul>
        </>
      )}

      {unmatched.length > 0 && (
        <details>
          <summary>{tn(unmatched.length, "{n} POS item isn't on our menu", "{n} POS items aren't on our menu")}</summary>
          <p className="muted small">{t("Nothing is created for these. If one is a dish we have under another name, pick it and its prices are imported too.")}</p>
          <ul className="plain-list">
            {unmatched.map((it) => (
              <li key={it.code}>
                <span className="grow">
                  <span dir="rtl">{it.name}</span>{" "}
                  <small className="muted">
                    {it.categoryName} · {priceRange(it)}
                  </small>
                </span>
                <Select value={chosen(it) ? enc(chosen(it)!) : NOT_ON_MENU} onChange={(e) => setLinks((x) => ({ ...x, [it.code]: dec(e.target.value) }))} aria-label={t("Dish")}>
                  {dishChoices(it)}
                </Select>
              </li>
            ))}
          </ul>
        </details>
      )}

      {p.newGroups.length > 0 && (
        <>
          <h3>{t("Choices to add")}</h3>
          <p className="muted small">{t("The POS offers these choices with dishes that have none here yet. Their names are in Arabic only; add English names in the catalog.")}</p>
          <ul className="plain-list">
            {p.newGroups.map((g) => (
              <li key={groupKey(g)}>
                <label className="pos-pick">
                  <input
                    type="checkbox"
                    checked={!skipGroups.has(groupKey(g))}
                    onChange={(e) =>
                      setSkipGroups((s) => {
                        const n = new Set(s);
                        if (e.target.checked) n.delete(groupKey(g));
                        else n.add(groupKey(g));
                        return n;
                      })
                    }
                  />
                  <strong>{label({ productId: g.productId })}</strong> <span dir="rtl">{g.nameAr}</span>
                  <small className="muted" dir="rtl">
                    {g.options.map((o) => o.nameAr).join("، ")}
                  </small>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}

      {confident.length > 0 && (
        <details>
          <summary>{tn(confident.length, "{n} item matched by name or by its POS code", "{n} items matched by name or by their POS code")}</summary>
          <ul className="plain-list">
            {confident.map((it) => (
              <li key={it.code}>
                <span className="grow">
                  <span dir="rtl">{it.name}</span> <span className="muted">→</span> {label(it.match!)}
                </span>
                <small className="muted">{priceRange(it)}</small>
              </li>
            ))}
          </ul>
        </details>
      )}

      {p.unmatchedProducts.length > 0 && (
        <details>
          <summary>{tn(p.unmatchedProducts.length, "{n} of our dishes isn't in the file", "{n} of our dishes aren't in the file")}</summary>
          <p className="muted small">{t("Their prices stay as they are.")}</p>
          <ul className="plain-list">
            {p.unmatchedProducts.map((d) => (
              <li key={d.productId}>{nm(d)}</li>
            ))}
          </ul>
        </details>
      )}

      <Notice kind="error">{error ?? catalog.error}</Notice>
      <div className="row-end">
        <button className="ghost" onClick={onDiscard}>
          {t("Discard")}
        </button>
        {can("catalog.edit") && can("price.edit") && can("branch.price.edit") ? (
          <button className="primary" disabled={busy} onClick={() => void accept()}>
            {busy ? t("Importing…") : t("Accept into the draft")}
          </button>
        ) : (
          <span className="muted">{t("Someone who can edit the catalog, master prices and branch prices must accept this import.")}</span>
        )}
      </div>
    </section>
  );
}

/** Download the last Deyafa file with today's prices written in, ready to load into the POS. */
