import { useMemo, useState } from "react";
import { api, get, type Catalog, type PosAcceptResult, type PosDuplicateSet, type PosImportJob, type PosMergeChoice, type PosTarget } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { PublishLink } from "../PublishLink";
import { copyPosPhotos } from "../posPhotos";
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
/** The Foodics products file's own price list (FOODICS_PRICE_LIST): always the dine-in price. */
const FOODICS_OWN_PRICE = "price";
const channelChoices = (current: string) =>
  Object.entries({ ...CHANNELS, ...(CHANNELS[current] ? {} : { [current]: current }) }).map(([k, v]) => (
    <option key={k} value={k}>
      {t(v)}
    </option>
  ));
const NEW_DISH = "new";
/** newGroups name a dish this import adds as "new:<item code>". */
const NEW_PREFIX = "new:";
const enc = (x: PosTarget) => (x.optionId ? `${x.productId}/${x.optionId}` : x.productId);
const dec = (v: string): PosTarget | null => {
  if (!v) return null;
  const [productId, optionId] = v.split("/");
  return optionId ? { productId: productId!, optionId } : { productId: productId! };
};

/** Section names compared the way the import matches them to existing sections (spelling variants of Arabic letters ignored). */
const sectionKey = (ar: string, en = "") =>
  ar
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim() || en.trim().toLowerCase();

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
/** The branch picker's choice that makes a branch from the price list. */
const NEW_BRANCH = "__new";

export function PosImport({ brandId, job: initial, onDone, onDiscard }: { brandId: string; job: PosImportJob; onDone: (r: PosAcceptResult) => void; onDiscard: () => void }) {
  const { branches, brands, reload: reloadOrg } = useOrg();
  const { can } = useSession();
  const [job, setJob] = useState(initial);
  const [links, setLinks] = useState<Record<string, PosTarget | null>>({});
  const [skipGroups, setSkipGroups] = useState<Set<string>>(new Set());
  // Item code → add it as a new dish or not, where the person changed the preview's proposal.
  const [create, setCreate] = useState<Record<string, boolean>>({});
  const [usePhotos, setUsePhotos] = useState(true);
  const [copying, setCopying] = useState<{ done: number; total: number } | null>(null);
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
  const adding = (it: Item) => it.role === "dish" && !chosen(it) && (it.code in create ? create[it.code]! : !!it.create);
  const suggested = p.items.filter((i) => i.match?.how === "suggested");
  // Choices offered with a dish come in under "Choices to add", not one by one.
  const inGroups = new Set(p.newGroups.flatMap((g) => g.options.map((o) => o.code)));
  const unmatched = p.items.filter((i) => !i.match && !(i.role === "option" && inGroups.has(i.code)));
  const newDishes = p.items.filter(adding);
  const itemByCode = new Map(p.items.map((i) => [i.code, i]));
  // A new dish's choices only count while the dish is being added.
  const groupsShown = p.newGroups.filter((g) => !g.productId.startsWith(NEW_PREFIX) || adding(itemByCode.get(g.productId.slice(NEW_PREFIX.length))!));
  const confident = p.items.filter((i) => i.match && i.match.how !== "suggested");
  const groupKey = (g: PosImportJob["preview"]["newGroups"][number]) => `${g.itemCode}:${g.categoryCode}`;

  // Scope: which of this brand's branches the file's prices reach, and why each POS item is here.
  const branchName = (id: string) => nm(branches.find((b) => b.id === id)) || t("A branch");
  const soldAt = (it: Item) => [...new Set(Object.values(it.prices).flatMap((byBranch) => Object.keys(byBranch)))];
  const pricedBranches = [...new Set(p.items.flatMap(soldAt))];
  // POS items with no match, by their POS category, so a whole section from another brand is easy to leave out.
  const existingSections = new Set((catalog.data?.categories ?? []).map((c) => sectionKey(c.name.ar, c.name.en)));
  const posSections = [...unmatched.reduce((m, it) => {
    const key = sectionKey(it.categoryName, it.categoryNameEn);
    const s = m.get(key) ?? { key, name: nm({ nameEn: it.categoryNameEn ?? it.categoryName, nameAr: it.categoryName }) || t("Other"), items: [] as Item[] };
    s.items.push(it);
    return m.set(key, s);
  }, new Map<string, { key: string; name: string; items: Item[] }>()).values()];
  const isNewSection = (key: string) => !!catalog.data && !existingSections.has(key);
  const newSections = posSections.filter((s) => isNewSection(s.key) && s.items.some(adding));
  const setSection = (items: Item[], add: boolean) => {
    const dishes = items.filter((it) => it.role === "dish");
    setCreate((x) => ({ ...x, ...Object.fromEntries(dishes.map((it) => [it.code, add])) }));
    setLinks((x) => ({ ...x, ...Object.fromEntries(dishes.map((it) => [it.code, null])) }));
  };

  const remap = async (listId: string, change: { branchId?: string | null; channel?: string; newBranch?: boolean }) => {
    const l = p.lists.find((x) => x.listId === listId)!;
    const next = await run(() =>
      api<PosImportJob>("PUT", `/imports/${job.id}/pos-lists`, {
        lists: [
          {
            listId,
            branchId: change.branchId !== undefined ? change.branchId : l.branchId,
            channel: change.channel ?? l.channel,
            ...(change.newBranch ? { newBranch: true } : {}),
          },
        ],
      }),
    );
    if (next) setJob(next);
    // A branch made from the list shows in every branch picker.
    if (next && change.newBranch) await reloadOrg();
  };

  /** Merge a set of repeated choices or not, or pick the price a merged option takes; then match again. */
  const merge = async (set: PosDuplicateSet, change: Partial<PosMergeChoice>) => {
    const now = p.merges?.[set.id] ?? { merge: true };
    const choice = { ...now, ...change, prices: { ...now.prices, ...change.prices } };
    const next = await run(() => api<PosImportJob>("PUT", `/imports/${job.id}/pos-merges`, { merges: { ...p.merges, [set.id]: choice } }));
    if (next) setJob(next);
  };
  /** The price a merged option takes: the person's pick, else the one most copies have (ties: the lowest). */
  const mergedPrice = (set: PosDuplicateSet, o: PosDuplicateSet["options"][number]) => {
    const picked = p.merges?.[set.id]?.prices?.[o.codes[0]!];
    if (picked !== undefined) return picked;
    const n = new Map<number, number>();
    for (const v of o.prices) if (v !== null) n.set(v, (n.get(v) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
  };

  const accept = async () => {
    const groups = groupsShown.map(groupKey).filter((k) => !skipGroups.has(k));
    const r = await run(() =>
      api<PosAcceptResult>("POST", `/imports/${job.id}/accept`, {
        links,
        groups,
        create: newDishes.map((i) => i.code),
        photos: usePhotos,
      }),
    );
    if (!r) return;
    if (r.photos.length) setCopying({ done: 0, total: r.photos.length });
    const { added, failed, reason } = await copyPosPhotos(r.photos, (done) => setCopying({ done, total: r.photos.length }));
    setCopying(null);
    onDone({ ...r, photosAdded: added, photosFailed: failed, photosReason: reason });
  };
  const withPhotos = p.items.filter((i) => i.imageUrl && (i.match || adding(i))).length;

  const dishChoices = (it: Item) => (
    <>
      {it.role === "dish" && <option value={NEW_DISH}>{t("Add as a new dish")}</option>}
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
  const noBranches = !foodics && !branches.some((x) => x.brandId === brandId);
  const canAddBranch = !foodics && can("branch.manage");
  const brandLabel = nm(brands.find((b) => b.id === brandId) ?? { nameEn: "", nameAr: "" });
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
                  <td>
                    {/* The products file's own price is the dish price; a price tag or "- Breadfast" list can be any channel. */}
                    {l.listId === FOODICS_OWN_PRICE ? (
                      t(CHANNELS[l.channel] ?? l.channel)
                    ) : (
                      <Select value={l.channel} disabled={busy} onChange={(e) => void remap(l.listId, { channel: e.target.value })} aria-label={t("Channel")}>
                        {channelChoices(l.channel)}
                      </Select>
                    )}
                  </td>
                </>
              ) : (
                <>
                  <td>
                    <Select
                      value={l.branchId ?? ""}
                      disabled={busy}
                      onChange={(e) => void remap(l.listId, e.target.value === NEW_BRANCH ? { branchId: null, newBranch: true } : { branchId: e.target.value || null })}
                      aria-label={t("Branch")}
                    >
                      <option value="">{t("Not used")}</option>
                      {canAddBranch && <option value={NEW_BRANCH}>{t("+ New branch for {brand}, named from this list", { brand: brandLabel })}</option>}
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
                      {channelChoices(l.channel)}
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

  const newName = (code: string) => {
    const it = itemByCode.get(code)!;
    return `${nm({ nameEn: it.nameEn ?? it.name, nameAr: it.name })} (${t("new")})`;
  };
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

      <Notice kind="info">
        <strong>{t("Importing into {brand}", { brand: brandLabel })}</strong>
        <div>
          {foodics
            ? t("Foodics prices apply to every branch, so every product in the file is included, including other brands' products if the file has them. Leave out sections that aren't {brand}'s below.", { brand: brandLabel })
            : pricedBranches.length
              ? t("Only POS items with a price at {brand}'s branches are included: {branches}.", { brand: brandLabel, branches: pricedBranches.map(branchName).join(t(", ")) })
              : t("No POS item has a price at {brand}'s branches yet. Assign the price lists below first.", { brand: brandLabel })}
        </div>
      </Notice>

      <h3>{t("Price lists")}</h3>
      <p className="muted small">
        {foodics
          ? t("Foodics exports one price for all branches, products ending in \"- Breadfast\" as the Breadfast price of the same dish, and price tags as an aggregator's own prices. Pick the channel each price tag is for.")
          : t("Say which branch and channel each Deyafa price list is for. Lists for other brands' branches are used when importing for that brand.")}
      </p>
      {noBranches && (
        <Notice kind="info">
          {canAddBranch
            ? t("This brand has no branches yet, so the Deyafa prices have nowhere to go. Below, pick \"+ New branch\" on each of this brand's dine-in lists: the branch is named from the list, and its Talabat and Breadfast lists follow.")
            : t("This brand has no branches yet, so the Deyafa prices have nowhere to go. Ask someone who can manage branches to add them, then import again.")}
        </Notice>
      )}
      {listTable(mine)}
      {others.length > 0 && (
        <details open={noBranches}>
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
          <strong>{newDishes.length}</strong> {t("new dishes")}
        </div>
        <div>
          <strong>{unmatched.length - newDishes.length}</strong> {t("not on our menu")}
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
        <>
          <h3>{tn(unmatched.length, "{n} POS item isn't on our menu yet", "{n} POS items aren't on our menu yet")}</h3>
          <p className="muted small">
            {t("New dishes are added with their section, names, prices and choices, and switched on at the branches that sell them. If one is a dish we have under another name, pick it instead; pick \"Not on our menu\" to leave it out.")}
          </p>
          {newSections.length > 0 && (
            <Notice kind="warning">
              {tn(
                newSections.length,
                "New dishes would start {n} section {brand} doesn't have: {sections}. Check it belongs to {brand}, or leave it out.",
                "New dishes would start {n} sections {brand} doesn't have: {sections}. Check they belong to {brand}, or leave them out.",
                { brand: brandLabel, sections: newSections.map((x) => x.name).join(t(", ")) },
              )}
            </Notice>
          )}
          {posSections.map((sec) => {
            const added = sec.items.filter(adding).length;
            return (
              <details key={sec.key} className="pos-section" open={posSections.length <= 4}>
                <summary>
                  <strong>{sec.name}</strong> <span className="muted">{tn(sec.items.length, "{n} item", "{n} items")}{added ? ` · ${tn(added, "{n} new dish", "{n} new dishes")}` : ""}</span>
                  {isNewSection(sec.key) && <span className="pill warn">{t("New section")}</span>}
                </summary>
                <div className="row-end">
                  <button type="button" className="ghost" onClick={() => setSection(sec.items, false)}>
                    {t("Leave this section out")}
                  </button>
                  <button type="button" className="ghost" onClick={() => setSection(sec.items, true)}>
                    {t("Add its dishes")}
                  </button>
                </div>
                <ul className="plain-list">
                  {sec.items.map((it) => (
                    <li key={it.code}>
                        <span className="grow">
                          <span dir="rtl">{it.name}</span>
                          {it.nameEn && <span> · {it.nameEn}</span>}{" "}
                          <small className="muted">
                            {priceRange(it)}
                            {!foodics && soldAt(it).length > 0 && ` · ${t("priced at {branches}", { branches: soldAt(it).map(branchName).join(t(", ")) })}`}
                          </small>
                        </span>
                        <Select
                          value={chosen(it) ? enc(chosen(it)!) : adding(it) ? NEW_DISH : NOT_ON_MENU}
                          onChange={(e) => {
                            const v = e.target.value;
                            setCreate((x) => ({ ...x, [it.code]: v === NEW_DISH }));
                            setLinks((x) => ({ ...x, [it.code]: v === NEW_DISH ? null : dec(v) }));
                          }}
                          aria-label={t("Dish")}
                        >
                          {dishChoices(it)}
                        </Select>
                      </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </>
      )}

      {(p.duplicates ?? []).length > 0 && (
        <>
          <h3>{t("Repeated choices")}</h3>
          <p className="muted small">{t("The POS repeats these choices under several names. Merged, each dish offers them once and guests pick as many as all the copies together. Exporting writes the merged price to every copy.")}</p>
          <ul className="plain-list">
            {p.duplicates!.map((set) => {
              const merged = p.merges?.[set.id]?.merge !== false;
              const differ = set.options.filter((o) => new Set(o.prices).size > 1);
              return (
                <li key={set.id} className="stack">
                  <label className="pos-pick">
                    <input type="checkbox" checked={merged} disabled={busy} onChange={(e) => void merge(set, { merge: e.target.checked })} />
                    <strong>{tn(set.categoryNames.length, "Merge {n} copy into one: {name}", "Merge {n} copies into one: {name}", { name: nm({ nameEn: set.mergedNameEn ?? set.mergedName, nameAr: set.mergedName }) })}</strong>
                    <small className="muted" dir="rtl">
                      {set.categoryNames.join("، ")}
                    </small>
                    <small className="muted">{tn(set.options.length, "{n} choice each", "{n} choices each")}</small>
                  </label>
                  {merged && differ.length > 0 && (
                    <>
                      <small className="muted">{t("Some copies have different prices. Pick the price each choice keeps:")}</small>
                      <ul className="plain-list">
                        {differ.map((o) => (
                          <li key={o.codes[0]}>
                            <span className="grow">{nm({ nameEn: o.nameEn ?? o.name, nameAr: o.name })}</span>
                            <Select
                              value={String(mergedPrice(set, o))}
                              disabled={busy}
                              onChange={(e) => void merge(set, { prices: { [o.codes[0]!]: Number(e.target.value) } })}
                              aria-label={t("Price")}
                            >
                              {[...new Set(o.prices.filter((v): v is number => v !== null))]
                                .sort((a, b) => a - b)
                                .map((v) => (
                                  <option key={v} value={v}>
                                    {money(Math.round(v * 100))} ({tn(o.prices.filter((x) => x === v).length, "{n} copy", "{n} copies")})
                                  </option>
                                ))}
                            </Select>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {groupsShown.length > 0 && (
        <>
          <h3>{t("Choices to add")}</h3>
          <p className="muted small">
            {foodics
              ? t("Foodics offers these choices with dishes that have none here yet. They come with their English and Arabic names, prices and how many to pick.")
              : t("The POS offers these choices with dishes that have none here yet. Their names are in Arabic only; add English names in the catalog.")}
          </p>
          <ul className="plain-list">
            {groupsShown.map((g) => (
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
                  <strong>{g.productId.startsWith(NEW_PREFIX) ? newName(g.itemCode) : label({ productId: g.productId })}</strong> <span dir="rtl">{g.nameAr}</span>
                  {g.minChoices !== null && g.minChoices > 1 && g.minChoices === g.maxChoices && <small className="muted">{tn(g.minChoices, "pick {n}", "pick {n}")}</small>}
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

      {withPhotos > 0 && (
        <label className="pos-pick">
          <input type="checkbox" checked={usePhotos} onChange={(e) => setUsePhotos(e.target.checked)} />
          {t("Use the Foodics photos for dishes that don't have one")}
        </label>
      )}

      <p className="muted small" role="status">
        {t("Accepting changes the {brand} draft. Linked to the POS with its prices: {matched}. New dishes: {created} (new sections: {sections}). Choice groups added: {groups}. Guests see nothing until each branch publishes.", {
          brand: brandLabel,
          matched: p.items.filter((i) => chosen(i)).length,
          created: newDishes.length,
          sections: newSections.length,
          groups: groupsShown.filter((g) => !skipGroups.has(groupKey(g))).length,
        })}
      </p>
      <Notice kind="error">{error ?? catalog.error}</Notice>
      {copying && <Notice kind="info">{t("Copying photos from Foodics: {done} of {total}. Keep this page open until it finishes.", copying)}</Notice>}
      <div className="row-end">
        <button className="ghost" onClick={onDiscard}>
          {t("Discard")}
        </button>
        {can("catalog.edit") && can("price.edit") && can("branch.price.edit") ? (
          <button className="primary" disabled={busy || !!copying} onClick={() => void accept()}>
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
