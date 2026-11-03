import { Select } from "../Select";
import { useConfirm } from "../Confirm";
import { useMemo, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { api, get, type Catalog, type Promotion, type PromotionKind, type Schedule } from "../api";
import { useOrg } from "../Shell";
import { PublishLink } from "../PublishLink";
import { useSession } from "../session";
import { ScheduleEditor, cleanSchedule, scheduleText } from "../schedule";
import { Bilingual, Loading, Notice, money, parsePounds, toPounds, useAction, useLoad } from "../ui";
import { nm, t, useLang } from "../i18n";
import { useSectionFind } from "../SectionFind";

/** A catalog name ({ en, ar }) in the dashboard's language. */
const ln = (n: { en: string; ar: string }) => nm({ nameEn: n.en, nameAr: n.ar });

const KINDS: Record<PromotionKind, string> = {
  percent_off: "Percent off",
  amount_off: "Amount off",
  fixed_price: "Set a special price",
};

const offerText = (p: Pick<Promotion, "kind" | "value">) =>
  p.kind === "percent_off" ? t("{n}% off", { n: p.value }) : p.kind === "amount_off" ? t("{amount} off", { amount: money(p.value) }) : t("Special price {amount}", { amount: money(p.value) });

/**
 * Brand offers: a percentage, an amount off or a special price on chosen sections, dishes or
 * options, at chosen branches and times. Offers reach guests when each branch publishes, and go
 * through that branch's approval rules first.
 */
export function Promotions() {
  const { brandId } = useParams();
  const { brands, branches } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const { can } = useSession();
  const ask = useConfirm();
  const [archived, setArchived] = useState(false);
  const list = useLoad(() => get<Promotion[]>(`/brands/${brandId}/promotions${archived ? "?archived=1" : ""}`), [brandId, archived]);
  const catalog = useLoad(() => get<Catalog>(`/brands/${brandId}/catalog`), [brandId]);
  const [editing, setEditing] = useState<Promotion | "new" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const { lang } = useLang();
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of catalog.data?.categories ?? []) m.set(c.id, ln(c.name));
    for (const p of catalog.data?.products ?? []) {
      m.set(p.id, ln(p.name));
      for (const g of p.optionGroups) for (const o of g.options) m.set(o.id, `${ln(p.name)} (${ln(o.name)})`);
    }
    return m;
  }, [catalog.data, lang]);

  const end = async (p: Promotion) => {
    if (!(await ask({ title: t("End \"{name}\"?", { name: nm(p) }), body: t("Each branch drops it at its next publish."), confirmLabel: t("End offer"), danger: true }))) return;
    if (await run(() => api("POST", `/promotions/${p.id}/archive`))) {
      setSaved(t("Ended \"{name}\". Guests stop seeing it after each branch publishes.", { name: nm(p) }));
      await list.reload();
    }
  };

  if (list.error || catalog.error) return <Notice kind="error">{list.error ?? catalog.error}</Notice>;
  if (!list.data || !catalog.data) return <Loading what={t("offers")} />;
  const branchName = (id: string) => nm(brandBranches.find((b) => b.id === id)) || t("Another branch");
  const targets = (p: Promotion) => [...p.categoryIds, ...p.productIds, ...p.optionIds].map((id) => names.get(id) ?? t("Removed item"));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Promotions")}</h1>
          <p className="muted">
            {t("{brand}: special prices for chosen dishes, branches and times. Guests see the old price struck through. Offers go live when each branch publishes, after approval when its rules ask for it.", { brand: nm(brand) })}
          </p>
        </div>
        {can("promotion.edit") && (
          <button className="primary" onClick={() => setEditing("new")}>
            {t("New offer")}
          </button>
        )}
      </div>
      <Notice kind="success">
        {saved && (
          <>
            {saved} <PublishLink brandId={brandId!} />
          </>
        )}
      </Notice>
      <Notice kind="error">{error}</Notice>
      <div className="toolbar">
        <label className="check">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
          {t("Show ended offers")}
        </label>
      </div>
      {list.data.length === 0 ? (
        <p className="card muted">{t("No offers.")}</p>
      ) : (
        <table className="table card">
          <thead>
            <tr>
              <th>{t("Offer")}</th>
              <th>{t("Applies to")}</th>
              <th>{t("Where and when")}</th>
              <th className="num">{t("Priority")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.map((p) => {
              const tg = targets(p);
              return (
                <tr key={p.id} className={p.archivedAt ? "ended" : ""}>
                  <td>
                    <Bilingual en={p.nameEn} ar={p.nameAr} />
                    <small className="block">
                      {offerText(p)}
                      {p.allowZeroPrice && <span className="pill warn">{t("Can be free")}</span>}
                      {p.archivedAt && <span className="pill">{t("Ended")}</span>}
                    </small>
                  </td>
                  <td>
                    <small className="muted">
                      {tg.slice(0, 4).join(t(", "))}
                      {tg.length > 4 ? ` ${t("and {n} more", { n: tg.length - 4 })}` : ""}
                    </small>
                  </td>
                  <td>
                    <small>{p.allBranches ? t("All branches") : p.branchIds.map(branchName).join(t(", "))}</small>
                    <small className="muted block">{scheduleText(p.schedule)}</small>
                  </td>
                  <td className="num">{p.priority}</td>
                  <td className="actions">
                    {can("promotion.edit") && !p.archivedAt && (
                      <>
                        <button className="ghost" onClick={() => setEditing(p)}>
                          {t("Edit")}
                        </button>
                        <button className="ghost" disabled={busy} onClick={() => void end(p)}>
                          {t("End")}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {editing && (
        <EditPromotion
          brandId={brandId!}
          promotion={editing === "new" ? null : editing}
          catalog={catalog.data}
          branches={brandBranches}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => {
            setEditing(null);
            setSaved(msg);
            await list.reload();
          }}
        />
      )}
    </>
  );
}

function EditPromotion(props: {
  brandId: string;
  promotion: Promotion | null;
  catalog: Catalog;
  branches: { id: string; nameEn: string; nameAr?: string | null }[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const { brandId, promotion: p, catalog, branches, onClose, onSaved } = props;
  const { can } = useSession();
  const [nameEn, setNameEn] = useState(p?.nameEn ?? "");
  const [nameAr, setNameAr] = useState(p?.nameAr ?? "");
  const [kind, setKind] = useState<PromotionKind>(p?.kind ?? "percent_off");
  const [value, setValue] = useState(p ? (p.kind === "percent_off" ? String(p.value) : toPounds(p.value)) : "");
  const [priority, setPriority] = useState(String(p?.priority ?? 0));
  const [schedule, setSchedule] = useState<Schedule>(p?.schedule ?? {});
  const [allBranches, setAllBranches] = useState(p?.allBranches ?? false);
  const [branchIds, setBranchIds] = useState<string[]>(p?.branchIds ?? []);
  const [categoryIds, setCategoryIds] = useState<string[]>(p?.categoryIds ?? []);
  const sectionFind = useSectionFind(catalog.categories, categoryIds);
  const [productIds, setProductIds] = useState<string[]>(p?.productIds ?? []);
  const [optionIds, setOptionIds] = useState<string[]>(p?.optionIds ?? []);
  const [allowZeroPrice, setAllowZeroPrice] = useState(p?.allowZeroPrice ?? false);
  const [query, setQuery] = useState("");
  const { busy, error, setError, run } = useAction();

  const toggle = (set: (f: (x: string[]) => string[]) => void) => (id: string) => set((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const q = query.trim().toLowerCase();
  // Picked dishes always show, so they can be unpicked; others show when they match the search.
  const dishes = catalog.products.filter(
    (d) => productIds.includes(d.id) || d.optionGroups.some((g) => g.options.some((o) => optionIds.includes(o.id))) || (q && `${d.name.en} ${d.name.ar}`.toLowerCase().includes(q)),
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const amount = kind === "percent_off" ? (/^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : undefined) : parsePounds(value);
    if (amount == null) return setError(kind === "percent_off" ? t("Type the percentage, for example 20.") : t("Type the amount in pounds, for example 50."));
    if (!/^-?\d+$/.test(priority.trim())) return setError(t("Priority must be a whole number."));
    if (!allBranches && !branchIds.length) return setError(t("Choose at least one branch."));
    if (!categoryIds.length && !productIds.length && !optionIds.length) return setError(t("Choose the sections, dishes or options the offer applies to."));
    if (schedule.weekly?.some((w) => !w.days.length)) return setError(t("Pick at least one day for each set of hours."));
    const body = {
      nameEn: nameEn.trim(),
      nameAr: nameAr.trim(),
      kind,
      value: amount,
      priority: Number(priority),
      schedule: cleanSchedule(schedule),
      allBranches,
      branchIds: allBranches ? [] : branchIds,
      categoryIds,
      productIds,
      optionIds,
      ...(can("promotion.zero_price") ? { allowZeroPrice } : {}),
    };
    const ok = await run(() => (p ? api("PATCH", `/promotions/${p.id}`, body) : api("POST", `/brands/${brandId}/promotions`, body)));
    if (ok) onSaved(t("Saved \"{name}\". It reaches guests after each branch publishes it.", { name: nm(body) }));
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog wide" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={p ? t("Edit offer") : t("New offer")}>
        <h2>{p ? t("Edit offer") : t("New offer")}</h2>
        <div className="grid-2">
          <label>
            {t("Name (English)")}
            <input value={nameEn} onChange={(e) => setNameEn(e.target.value)} placeholder="Lunch deal" />
          </label>
          <label>
            الاسم (عربي)
            <input dir="rtl" lang="ar" value={nameAr} onChange={(e) => setNameAr(e.target.value)} placeholder="عرض الغداء" />
          </label>
        </div>
        <div className="grid-3">
          <label>
            {t("Offer")}
            <Select value={kind} onChange={(e) => setKind(e.target.value as PromotionKind)}>
              {Object.entries(KINDS).map(([k, label]) => (
                <option key={k} value={k}>
                  {t(label)}
                </option>
              ))}
            </Select>
          </label>
          <label>
            {kind === "percent_off" ? t("Percent") : kind === "amount_off" ? t("Amount off (EGP)") : t("Special price (EGP)")}
            <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} required />
          </label>
          <label>
            {t("Priority")}
            <input inputMode="numeric" value={priority} onChange={(e) => setPriority(e.target.value)} />
            <small className="muted">{t("When two offers hit the same price, the higher one wins. A tie blocks publishing.")}</small>
          </label>
        </div>

        <div>
          <p className="label">{t("Branches")}</p>
          <label className="check">
            <input type="checkbox" checked={allBranches} onChange={(e) => setAllBranches(e.target.checked)} />
            {t("Every branch of the brand, including new ones")}
          </label>
          {!allBranches && (
            <div className="chips">
              {branches.map((b) => (
                <button type="button" key={b.id} className={`chip${branchIds.includes(b.id) ? " on" : ""}`} aria-pressed={branchIds.includes(b.id)} onClick={() => toggle(setBranchIds)(b.id)}>
                  {nm(b)}
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          <p className="label">{t("Whole sections")}</p>
          {sectionFind.box}
          <div className="chips">
            {sectionFind.shown.map((c) => (
              <button type="button" key={c.id} className={`chip${categoryIds.includes(c.id) ? " on" : ""}`} aria-pressed={categoryIds.includes(c.id)} onClick={() => toggle(setCategoryIds)(c.id)}>
                {ln(c.name)}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="label">{t("Dishes, or single sizes and extras")}</p>
          <input type="search" placeholder={t("Search dishes in English or Arabic")} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("Search dishes")} />
          <div className="check-list">
            {dishes.slice(0, 40).map((d) => (
              <div key={d.id}>
                <label className="check">
                  <input type="checkbox" checked={productIds.includes(d.id)} onChange={() => toggle(setProductIds)(d.id)} />
                  <Bilingual en={d.name.en} ar={d.name.ar} />
                  <small className="muted">{t("whole dish")}</small>
                </label>
                {d.optionGroups.flatMap((g) =>
                  g.options.map((o) => (
                    <label key={o.id} className="check sub">
                      <input type="checkbox" checked={optionIds.includes(o.id)} onChange={() => toggle(setOptionIds)(o.id)} />
                      {ln(g.name)}: {ln(o.name)} <small className="muted">{money(o.price)}</small>
                    </label>
                  )),
                )}
              </div>
            ))}
            {!q && !dishes.length && <small className="muted">{t("Search to pick single dishes.")}</small>}
          </div>
          <small className="muted">{t("A whole dish covers its price and every size. Extras keep their prices unless picked here.")}</small>
        </div>

        <ScheduleEditor value={schedule} onChange={setSchedule} />
        <small className="muted">{t("Times are each branch's local time.")}</small>

        {can("promotion.zero_price") ? (
          <label className="check">
            <input type="checkbox" checked={allowZeroPrice} onChange={(e) => setAllowZeroPrice(e.target.checked)} />
            {t("Allow the price to reach zero (a free item). Only an Owner can approve this.")}
          </label>
        ) : (
          p?.allowZeroPrice && <small className="muted">{t("This offer can make items free. Only an Owner can change that.")}</small>
        )}

        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {busy ? t("Saving…") : t("Save")}
          </button>
        </div>
      </form>
    </div>
  );
}
