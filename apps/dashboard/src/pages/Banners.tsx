import { Select } from "../Select";
import { useState, type FormEvent } from "react";
import { useParams } from "react-router";
import type { Localized } from "@menu/core";
import { api, get, type BannerRecord, type Catalog, type Promotion, type Schedule } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { ScheduleEditor, cleanSchedule, scheduleText } from "../schedule";
import { Bilingual, Loading, Notice, useAction, useLoad } from "../ui";

const STYLES = { highlight: "Gold", deep: "Charcoal", warm: "Warm" } as const;

/**
 * Banners at the top of the guest menu: brand-wide or for chosen branches, on a schedule, opening a
 * section or an offer. Guests see them at the branch's next publish or design publish.
 */
export function Banners() {
  const ask = useConfirm();
  const { brandId } = useParams();
  const { brands, branches } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const { can } = useSession();
  const list = useLoad(() => get<BannerRecord[]>(`/brands/${brandId}/banners`), [brandId]);
  const catalog = useLoad(() => get<Catalog>(`/brands/${brandId}/catalog`), [brandId]);
  const offers = useLoad(() => get<Promotion[]>(`/brands/${brandId}/promotions`), [brandId]);
  const [editing, setEditing] = useState<BannerRecord | "new" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const remove = async (b: BannerRecord) => {
    if (!(await ask({ title: `Remove "${b.headline.en || b.headline.ar}"?`, body: "Branches drop it at their next publish or design publish.", confirmLabel: "Remove banner", danger: true }))) return;
    if (await run(() => api("POST", `/banners/${b.id}/archive`))) {
      setSaved("Banner removed from the draft.");
      await list.reload();
    }
  };

  if (list.error || catalog.error) return <Notice kind="error">{list.error ?? catalog.error}</Notice>;
  if (!list.data || !catalog.data) return <Loading what="banners" />;
  const section = (id: string | null) => catalog.data!.categories.find((c) => c.id === id)?.name.en;
  const offer = (id: string | null) => offers.data?.find((p) => p.id === id)?.nameEn;
  const branchName = (id: string) => brandBranches.find((b) => b.id === id)?.nameEn ?? "Another branch";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Banners</h1>
          <p className="muted">{brand?.nameEn}: the slides at the top of the guest menu. Guests see changes when a branch publishes, or when the design is published.</p>
        </div>
        {can("banner.edit") && (
          <button className="primary" onClick={() => setEditing("new")}>
            New banner
          </button>
        )}
      </div>
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{error}</Notice>
      {list.data.length === 0 ? (
        <p className="card muted">No banners.</p>
      ) : (
        <table className="table card">
          <thead>
            <tr>
              <th>Banner</th>
              <th>Opens</th>
              <th>Where and when</th>
              <th className="num">Order</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.map((b) => (
              <tr key={b.id}>
                <td>
                  <span className={`banner-chip banner-${b.style}`}>{b.badge || STYLES[b.style]}</span>
                  <Bilingual en={b.headline.en} ar={b.headline.ar} />
                </td>
                <td>
                  <small>{section(b.categoryId) ?? offer(b.promotionId) ?? "—"}</small>
                </td>
                <td>
                  <small>{b.branchIds.length ? b.branchIds.map(branchName).join(", ") : "All branches"}</small>
                  <small className="muted block">{scheduleText(b.schedule)}</small>
                </td>
                <td className="num">{b.sort}</td>
                <td className="actions">
                  {can("banner.edit") && (
                    <>
                      <button className="ghost" onClick={() => setEditing(b)}>
                        Edit
                      </button>
                      <button className="ghost" disabled={busy} onClick={() => void remove(b)}>
                        Remove
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <EditBanner
          brandId={brandId!}
          banner={editing === "new" ? null : editing}
          sections={catalog.data.categories}
          offers={offers.data ?? []}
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

function LocalizedInputs({ label, value, onChange, placeholder }: { label: string; value: Localized; onChange: (v: Localized) => void; placeholder?: [string, string] }) {
  return (
    <div className="grid-2">
      <label>
        {label} (English)
        <input value={value.en} maxLength={120} onChange={(e) => onChange({ ...value, en: e.target.value })} placeholder={placeholder?.[0]} />
      </label>
      <label>
        {label} (عربي)
        <input dir="rtl" lang="ar" value={value.ar} maxLength={120} onChange={(e) => onChange({ ...value, ar: e.target.value })} placeholder={placeholder?.[1]} />
      </label>
    </div>
  );
}

function EditBanner(props: {
  brandId: string;
  banner: BannerRecord | null;
  sections: Catalog["categories"];
  offers: Promotion[];
  branches: { id: string; nameEn: string }[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const { brandId, banner: b, sections, offers, branches, onClose, onSaved } = props;
  const empty = { en: "", ar: "" };
  const [kicker, setKicker] = useState<Localized>(b?.kicker ?? empty);
  const [headline, setHeadline] = useState<Localized>(b?.headline ?? empty);
  const [meta, setMeta] = useState<Localized>(b?.meta ?? empty);
  const [badge, setBadge] = useState(b?.badge ?? "");
  const [imageUrl, setImageUrl] = useState(b?.imageUrl ?? "");
  const [style, setStyle] = useState<BannerRecord["style"]>(b?.style ?? "highlight");
  const [opens, setOpens] = useState(b?.categoryId ? `c:${b.categoryId}` : b?.promotionId ? `p:${b.promotionId}` : "");
  const [schedule, setSchedule] = useState<Schedule>(b?.schedule ?? {});
  const [branchIds, setBranchIds] = useState<string[]>(b?.branchIds ?? []);
  const [sort, setSort] = useState(String(b?.sort ?? 0));
  const { busy, error, setError, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!headline.en.trim() && !headline.ar.trim()) return setError("Give the banner a headline.");
    if (!/^-?\d+$/.test(sort.trim())) return setError("Order must be a whole number.");
    if (schedule.weekly?.some((w) => !w.days.length)) return setError("Pick at least one day for each set of hours.");
    const body = {
      kicker,
      headline,
      meta,
      badge: badge.trim(),
      imageUrl: imageUrl.trim() || null,
      style,
      categoryId: opens.startsWith("c:") ? opens.slice(2) : null,
      promotionId: opens.startsWith("p:") ? opens.slice(2) : null,
      schedule: cleanSchedule(schedule),
      branchIds,
      sort: Number(sort),
    };
    const ok = await run(() => (b ? api("PATCH", `/banners/${b.id}`, body) : api("POST", `/brands/${brandId}/banners`, body)));
    if (ok) onSaved(`Saved "${headline.en || headline.ar}" to the draft.`);
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog wide" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={b ? "Edit banner" : "New banner"}>
        <h2>{b ? "Edit banner" : "New banner"}</h2>
        <LocalizedInputs label="Small text above" value={kicker} onChange={setKicker} placeholder={["Today only", "اليوم فقط"]} />
        <LocalizedInputs label="Headline" value={headline} onChange={setHeadline} placeholder={["Lunch deal", "عرض الغداء"]} />
        <LocalizedInputs label="Details" value={meta} onChange={setMeta} placeholder={["Every day 12–5", "يوميًا ١٢–٥"]} />
        <div className="grid-3">
          <label>
            Big badge text
            <input value={badge} maxLength={12} onChange={(e) => setBadge(e.target.value)} placeholder="-20%" />
          </label>
          <label>
            Color
            <Select value={style} onChange={(e) => setStyle(e.target.value as BannerRecord["style"])}>
              {Object.entries(STYLES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Order
            <input inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value)} />
            <small className="muted">Lower shows first.</small>
          </label>
        </div>
        <label>
          Image link (https, optional)
          <input type="url" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="https://…" />
        </label>
        <label>
          Tapping it opens
          <Select value={opens} onChange={(e) => setOpens(e.target.value)}>
            <option value="">Nothing</option>
            <optgroup label="A section">
              {sections.map((c) => (
                <option key={c.id} value={`c:${c.id}`}>
                  {c.name.en || c.name.ar}
                </option>
              ))}
            </optgroup>
            {offers.length > 0 && (
              <optgroup label="An offer's dishes">
                {offers.map((p) => (
                  <option key={p.id} value={`p:${p.id}`}>
                    {p.nameEn || p.nameAr}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
        </label>
        <div>
          <p className="label">Branches</p>
          <div className="chips">
            <button type="button" className={`chip${branchIds.length === 0 ? " on" : ""}`} aria-pressed={branchIds.length === 0} onClick={() => setBranchIds([])}>
              All branches
            </button>
            {branches.map((br) => (
              <button
                type="button"
                key={br.id}
                className={`chip${branchIds.includes(br.id) ? " on" : ""}`}
                aria-pressed={branchIds.includes(br.id)}
                onClick={() => setBranchIds((x) => (x.includes(br.id) ? x.filter((y) => y !== br.id) : [...x, br.id]))}
              >
                {br.nameEn}
              </button>
            ))}
          </div>
        </div>
        <ScheduleEditor value={schedule} onChange={setSchedule} />
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
