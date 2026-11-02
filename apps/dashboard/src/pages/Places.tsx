import { useState, type FormEvent } from "react";
import type { Localized } from "@menu/core";
import { api, get } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { Select } from "../Select";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { lang, nm, t } from "../i18n";

interface Place {
  token: string;
  label: string;
  active: boolean;
  url: string;
  branches: { id: string; brandId: string; name: Localized; brand: Localized; hiddenBecause: "not-published" | "no-branch-code" | null }[];
}

const loc = (x: Localized) => (lang() === "ar" ? x.ar || x.en : x.en || x.ar);
const placeName = (p: Place) => p.label || t("Multi-brand code");

/**
 * The guest page leaves out a brand whose branch menu isn't published (or has no branch code), and
 * with one brand left it opens that menu straight away, with none it says the menu isn't found.
 * Say so on the card, or a fresh code looks broken when scanned.
 */
function GuestWarning({ place }: { place: Place }) {
  const hidden = place.branches.filter((b) => b.hiddenBecause);
  if (!place.active || !hidden.length) return null;
  const why = (b: Place["branches"][number]) =>
    `${loc(b.brand)} · ${loc(b.name)} (${b.hiddenBecause === "not-published" ? t("menu not published yet") : t("its branch QR code is switched off")})`;
  const shown = place.branches.length - hidden.length;
  return (
    <Notice kind="warning">
      {t("Guests don't see these yet: {list}.", { list: hidden.map(why).join(t(", ")) })}{" "}
      {shown === 0
        ? t("Scanning this code says the menu isn't found until one of them is published.")
        : shown === 1
          ? t("With only one brand to show, scanning opens its menu directly instead of the brand choice.")
          : t("The others show as usual.")}
    </Notice>
  );
}

/**
 * Multi-brand QR codes: for a location where the organization runs several brands side by side,
 * one printed code that opens a page where guests choose a brand by its logo, then that brand's
 * branch menu. Optional; nothing changes for guests until a code is made and printed.
 */
export function Places() {
  const { can } = useSession();
  const ask = useConfirm();
  const manage = can("qr.manage");
  const places = useLoad(() => get<Place[]>("/places"), []);
  const [editing, setEditing] = useState<Place | "new" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const setActive = async (p: Place, active: boolean) => {
    if (!active && !(await ask({ title: t("Switch off \"{name}\"?", { name: placeName(p) }), body: t("Scanning that printed card will stop opening the menu until you switch it back on."), confirmLabel: t("Switch off"), danger: true }))) return;
    if (await run(() => api("PATCH", `/places/${p.token}`, { active }))) await places.reload();
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Multi-brand QR codes")}</h1>
          <p className="muted">{t("For a location where several of your brands share the space: one code opens a page where guests choose a brand by its logo, then that brand's menu for the branch there. Branch and table codes keep opening their own menu.")}</p>
        </div>
        {manage && (
          <button className="primary" onClick={() => setEditing("new")}>
            {t("New multi-brand code")}
          </button>
        )}
      </div>
      <Notice kind="success">{done}</Notice>
      <Notice kind="error">{error}</Notice>
      {!places.data ? (
        <Loading />
      ) : places.data.length === 0 ? (
        <Notice>{t("No multi-brand codes yet. They are optional: make one only for a location with more than one of your brands.")}</Notice>
      ) : (
        <div className="qr-grid">
          {places.data.map((p) => (
            <div key={p.token} className={`card qr-card${p.active ? "" : " off"}`}>
              <div className="row">
                <strong>{placeName(p)}</strong>
                {!p.active && <span className="pill">{t("Off")}</span>}
              </div>
              <p className="muted small">{p.branches.map((b) => `${loc(b.brand)} · ${loc(b.name)}`).join(t(", "))}</p>
              <GuestWarning place={p} />
              <img src={`/api/places/${p.token}/code.svg`} alt={t("QR code for {name}", { name: placeName(p) })} width={140} height={140} loading="lazy" />
              <a className="small qr-url" href={p.url} target="_blank" rel="noreferrer">
                {p.url}
              </a>
              <div className="qr-actions">
                <a href={`/api/places/${p.token}/code.svg?caption=1`} download>
                  SVG
                </a>
                <a href={`/api/places/${p.token}/code.png?scale=16`} download>
                  PNG
                </a>
                <a href={`/api/places/${p.token}/code.pdf`} target="_blank" rel="noreferrer">
                  {t("PDF card")}
                </a>
                <button className="link" onClick={() => void navigator.clipboard?.writeText(p.url).then(() => setDone(t("Link copied.")))}>
                  {t("Copy link")}
                </button>
              </div>
              {manage && (
                <div className="row-end">
                  <button className="ghost" onClick={() => setEditing(p)}>
                    {t("Edit")}
                  </button>
                  {p.active ? (
                    <button className="ghost danger" disabled={busy} onClick={() => void setActive(p, false)}>
                      {t("Switch off")}
                    </button>
                  ) : (
                    <button className="ghost" disabled={busy} onClick={() => void setActive(p, true)}>
                      {t("Switch on")}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {editing && (
        <EditPlace
          place={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (created) => {
            setEditing(null);
            setDone(created ? t("Code made. Print it for that location; guests see each brand once its branch menu is published.") : t("Saved. The printed code stays the same."));
            await places.reload();
          }}
        />
      )}
    </>
  );
}

/** Name the code and pick, for each brand, its branch at this location (or leave the brand out). */
function EditPlace({ place, onClose, onSaved }: { place: Place | null; onClose: () => void; onSaved: (created: boolean) => void }) {
  const { brands, branches } = useOrg();
  const [label, setLabel] = useState(place?.label ?? "");
  const [picked, setPicked] = useState<Record<string, string>>(() => Object.fromEntries((place?.branches ?? []).map((b) => [b.brandId, b.id])));
  const { busy, error, setError, run } = useAction();
  // Guests see the brands in the order they appear here.
  const branchIds = brands.map((b) => picked[b.id]).filter((id): id is string => !!id);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (branchIds.length < 2) return setError(t("Choose a branch for at least two brands."));
    const body = { label: label.trim(), branchIds };
    if (await run(() => (place ? api("PATCH", `/places/${place.token}`, body) : api("POST", "/places", body)))) onSaved(!place);
  };
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={place ? t("Edit multi-brand code") : t("New multi-brand code")}>
        <h2>{place ? t("Edit multi-brand code") : t("New multi-brand code")}</h2>
        <label>
          {t("Name")}
          <input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder={t("For example, the location's name")} />
        </label>
        <p className="muted small">{t("For each brand at this location, choose its branch here. Leave out brands that aren't there.")}</p>
        {brands.map((brand) => (
          <label key={brand.id}>
            {nm(brand)}
            <Select value={picked[brand.id] ?? ""} onChange={(e) => setPicked({ ...picked, [brand.id]: e.target.value })} aria-label={nm(brand)}>
              <option value="">{t("Not at this location")}</option>
              {branches
                .filter((b) => b.brandId === brand.id)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {nm(b)}
                  </option>
                ))}
            </Select>
          </label>
        ))}
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy || branchIds.length < 2}>
            {place ? t("Save") : t("Make code")}
          </button>
        </div>
      </form>
    </div>
  );
}
