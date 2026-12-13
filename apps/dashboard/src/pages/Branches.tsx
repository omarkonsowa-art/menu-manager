import { Select } from "../Select";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, type Branch } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Notice, useAction } from "../ui";
import { nm, t, tn, tx } from "../i18n";
import { EditLocation } from "./BranchLocation";

const slugOf = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

/** The brand's branches: open a new one (with every catalog dish, or set up like an existing one), or copy one branch's setup onto another. */
export function Branches() {
  const { brandId } = useParams();
  const { brands, branches, reload } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const { can } = useSession();
  const [cloning, setCloning] = useState(false);
  const [copyTo, setCopyTo] = useState<Branch | null>(null);
  const [contactOf, setContactOf] = useState<Branch | null>(null);
  const [renaming, setRenaming] = useState<Branch | null>(null);
  const [locationOf, setLocationOf] = useState<Branch | null>(null);
  const [orderingOf, setOrderingOf] = useState<Branch | null>(null);
  const [done, setDone] = useState<{ text: string; branchId?: string; pin?: boolean } | null>(null);
  const pinNext = done?.pin ? brandBranches.find((b) => b.id === done.branchId) : undefined;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Branches")}</h1>
          <p className="muted">{t("{brand}: each branch chooses which dishes it sells and can set its own prices.", { brand: nm(brand) })}</p>
        </div>
        {can("branch.manage") && (
          <button className="primary" onClick={() => setCloning(true)}>
            {t("New branch")}
          </button>
        )}
      </div>
      {done && (
        <Notice kind="success">
          {done.text}{" "}
          {done.branchId && (
            <>
              {tx("{check} or {publish}.", { check: <Link to={`/branches/${done.branchId}/menu`}>{t("Check its dishes")}</Link>, publish: <Link to={`/branches/${done.branchId}/publish`}>{t("publish it")}</Link> })}
            </>
          )}
          {pinNext && can("branch.manage") && (
            <>
              {" "}
              <button type="button" className="ghost" onClick={() => setLocationOf(pinNext)}>
                {t("Pin it on the map")}
              </button>
            </>
          )}
        </Notice>
      )}
      {brandBranches.length === 0 && <p className="card muted">{t("No branches yet. Add the first one to get its QR code and menu link.")}</p>}
      <table className="table card" hidden={brandBranches.length === 0}>
        <thead>
          <tr>
            <th>{t("Branch")}</th>
            <th>{t("Address in links")}</th>
            <th>{t("Guest contact and info")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {brandBranches.map((b) => (
            <tr key={b.id}>
              <td>
                <Link to={`/branches/${b.id}/menu`}>{b.nameEn}</Link>
                <div className="muted small" dir="rtl" lang="ar">
                  {b.nameAr}
                </div>
              </td>
              <td className="muted">{b.slug}</td>
              <td className="muted small">{[b.phone && t("Phone {phone}", { phone: b.phone }), b.whatsapp && t("WhatsApp {phone}", { phone: b.whatsapp }), (b.hoursEn || b.hoursAr) && t("Hours"), b.wifiName && t("Wi-Fi")].filter(Boolean).join(" · ") || t("None")}</td>
              <td className="actions">
                {can("branch.manage") && (
                  <button className="ghost" onClick={() => setRenaming(b)}>
                    {t("Rename")}
                  </button>
                )}
                {can("branch.manage") && (
                  <button className="ghost" onClick={() => setContactOf(b)}>
                    {t("Edit contact and info")}
                  </button>
                )}
                {can("branch.manage") && (
                  <button className="ghost" onClick={() => setLocationOf(b)}>
                    {t("Location")}
                  </button>
                )}
                {can("branch.manage") && (
                  <button className="ghost" onClick={() => setOrderingOf(b)}>
                    {t("Online ordering")}
                  </button>
                )}
                {can("branch.assign") && brandBranches.length > 1 && (
                  <button className="ghost" onClick={() => setCopyTo(b)}>
                    {t("Copy setup from another branch")}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {cloning && (
        <CloneBranch
          brandId={brandId!}
          from={brandBranches}
          onClose={() => setCloning(false)}
          onDone={async (text, branchId) => {
            setCloning(false);
            setDone({ text, branchId, pin: true });
            await reload();
          }}
        />
      )}
      {contactOf && (
        <EditContact
          branch={contactOf}
          onClose={() => setContactOf(null)}
          onDone={async () => {
            setDone({ text: t("{branch}'s contact is saved. Guests see it after the branch's next publish.", { branch: nm(contactOf) }), branchId: contactOf.id });
            setContactOf(null);
            await reload();
          }}
        />
      )}
      {locationOf && (
        <EditLocation
          branch={locationOf}
          onClose={() => setLocationOf(null)}
          onDone={() => {
            setDone({ text: t("{branch} is pinned on the map. Crumb Dispatch uses it for routes and travel times from now on.", { branch: nm(locationOf) }) });
            setLocationOf(null);
          }}
        />
      )}
      {orderingOf && (
        <OnlineOrdering
          branch={orderingOf}
          onClose={() => setOrderingOf(null)}
          onDone={(on) => {
            setDone({ text: on ? t("Guests can now order delivery and pickup from {branch}'s menu link. New orders appear in the Dispatcher Console.", { branch: nm(orderingOf) }) : t("Online ordering is off for {branch}. Guests can still browse the menu.", { branch: nm(orderingOf) }) });
            setOrderingOf(null);
          }}
        />
      )}
      {renaming && (
        <RenameBranch
          branch={renaming}
          onClose={() => setRenaming(null)}
          onDone={async () => {
            setDone({ text: t("The branch is renamed. Guests see the new name after the branch's next publish."), branchId: renaming.id });
            setRenaming(null);
            await reload();
          }}
        />
      )}
      {copyTo && (
        <CopySetup
          to={copyTo}
          from={brandBranches.filter((b) => b.id !== copyTo.id)}
          onClose={() => setCopyTo(null)}
          onDone={(text) => {
            setCopyTo(null);
            setDone({ text, branchId: copyTo.id });
          }}
        />
      )}
    </>
  );
}

function CloneBranch({ brandId, from, onClose, onDone }: { brandId: string; from: Branch[]; onClose: () => void; onDone: (text: string, branchId: string) => void }) {
  const { can } = useSession();
  const [nameEn, setNameEn] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  // "" means a fresh branch selling every dish in the catalog; otherwise the branch to copy.
  const [copyFrom, setCopyFrom] = useState(can("branch.assign") ? (from[0]?.id ?? "") : "");
  const [prices, setPrices] = useState(can("branch.price.edit"));
  const { busy, error, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!copyFrom) {
      const fresh = await run(async () => {
        const b = await api<{ id: string; nameEn: string }>("POST", `/brands/${brandId}/branches`, { nameEn: nameEn.trim(), nameAr: nameAr.trim(), slug });
        const added = can("branch.assign") ? await api<{ activated: number }>("POST", `/branches/${b.id}/activate-all`) : { activated: 0 };
        return { ...b, dishes: added.activated };
      });
      if (fresh)
        onDone(
          tn(fresh.dishes, "{branch} is ready with {n} dish from the catalog. It has its own QR code, and guests see nothing until it's published.", "{branch} is ready with {n} dishes from the catalog. It has its own QR code, and guests see nothing until it's published.", { branch: nm({ nameEn: fresh.nameEn, nameAr: nameAr.trim() }) }),
          fresh.id,
        );
      return;
    }
    const r = await run(() =>
      api<{ id: string; nameEn: string; dishes: number; branchPrices: number }>("POST", `/brands/${brandId}/branches/clone`, { nameEn: nameEn.trim(), nameAr: nameAr.trim(), slug, copyFrom, prices }),
    );
    if (r) {
      const source = nm(from.find((b) => b.id === copyFrom)) || t("the other branch");
      const vars = { branch: nm({ nameEn: r.nameEn, nameAr: nameAr.trim() }), source, dishes: r.dishes };
      onDone(
        prices
          ? tn(r.branchPrices, "{branch} is set up like {source}: {dishes} dishes and {n} branch price. It has its own QR code, and guests see nothing until it's published.", "{branch} is set up like {source}: {dishes} dishes and {n} branch prices. It has its own QR code, and guests see nothing until it's published.", vars)
          : t("{branch} is set up like {source}: {dishes} dishes. It has its own QR code, and guests see nothing until it's published.", vars),
        r.id,
      );
    }
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("New branch")}>
        <h2>{t("New branch")}</h2>
        <div className="grid-2">
          <label>
            {t("Name (English)")}
            <input
              value={nameEn}
              required
              onChange={(e) => {
                setNameEn(e.target.value);
                if (!slugTouched) setSlug(slugOf(e.target.value));
              }}
              placeholder="Nasr City"
            />
          </label>
          <label>
            الاسم (عربي)
            <input dir="rtl" lang="ar" value={nameAr} required onChange={(e) => setNameAr(e.target.value)} placeholder="مدينة نصر" />
          </label>
        </div>
        <label>
          {t("Address in links")}
          <input
            value={slug}
            required
            pattern="[a-z0-9\-]{1,60}"
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
          />
          <small className="muted">{t("Lowercase letters, numbers and dashes.")}</small>
        </label>
        <label>
          {t("Set it up like")}
          <Select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} disabled={!can("branch.assign")}>
            <option value="">{t("Every dish in the catalog, master prices")}</option>
            {can("branch.assign") && from.map((b) => (
              <option key={b.id} value={b.id}>
                {nm(b)}
              </option>
            ))}
          </Select>
        </label>
        <label className="check" hidden={!copyFrom}>
          <input type="checkbox" checked={prices} disabled={!can("branch.price.edit")} onChange={(e) => setPrices(e.target.checked)} />
          <span>{t("Copy its branch prices too")}</span>
        </label>
        <p className="muted small">
          {copyFrom ? t("The new branch sells the same dishes, with the same sold-out states.") : t("Dishes added to the catalog later can be switched on per branch.")} {t("Nothing is published.")}
        </p>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {busy ? t("Creating…") : t("Create branch")}
          </button>
        </div>
      </form>
    </div>
  );
}

function CopySetup({ to, from, onClose, onDone }: { to: Branch; from: Branch[]; onClose: () => void; onDone: (text: string) => void }) {
  const { can } = useSession();
  const [fromBranchId, setFromBranchId] = useState(from[0]?.id ?? "");
  const [prices, setPrices] = useState(can("branch.price.edit"));
  const { busy, error, run } = useAction();
  const source = from.find((b) => b.id === fromBranchId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api<{ dishes: number; branchPrices: number }>("POST", `/branches/${to.id}/copy-setup`, { fromBranchId, prices }));
    if (r) {
      const vars = { to: nm(to), from: nm(source), dishes: r.dishes };
      onDone(
        prices
          ? tn(r.branchPrices, "{to} now sells the same {dishes} dishes as {from}, with {n} branch price. Guests see it after {to} publishes.", "{to} now sells the same {dishes} dishes as {from}, with {n} branch prices. Guests see it after {to} publishes.", vars)
          : t("{to} now sells the same {dishes} dishes as {from}. Guests see it after {to} publishes.", vars),
      );
    }
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("Copy setup")}>
        <h2>{t("Set up {branch} like another branch", { branch: nm(to) })}</h2>
        <label>
          {t("Copy from")}
          <Select value={fromBranchId} onChange={(e) => setFromBranchId(e.target.value)}>
            {from.map((b) => (
              <option key={b.id} value={b.id}>
                {nm(b)}
              </option>
            ))}
          </Select>
        </label>
        <label className="check">
          <input type="checkbox" checked={prices} disabled={!can("branch.price.edit")} onChange={(e) => setPrices(e.target.checked)} />
          <span>{t("Copy its branch prices too")}</span>
        </label>
        <Notice kind="warning">
          {prices
            ? t("This replaces which dishes {branch} sells and its branch prices in the draft. Guests keep seeing the current menu until it's published.", { branch: nm(to) })
            : t("This replaces which dishes {branch} sells in the draft. Guests keep seeing the current menu until it's published.", { branch: nm(to) })}
        </Notice>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy || !fromBranchId}>
            {busy ? t("Copying…") : t("Copy setup")}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * The branch's phone and WhatsApp (shown on the guest menu when nothing is available right now), and
 * its opening hours and guest Wi-Fi (shown near the end of the menu). All reach guests with the next publish.
 */
function EditContact({ branch, onClose, onDone }: { branch: Branch; onClose: () => void; onDone: () => void }) {
  const [phone, setPhone] = useState(branch.phone ?? "");
  const [whatsapp, setWhatsapp] = useState(branch.whatsapp ?? "");
  const [hoursEn, setHoursEn] = useState(branch.hoursEn ?? "");
  const [hoursAr, setHoursAr] = useState(branch.hoursAr ?? "");
  const [wifiName, setWifiName] = useState(branch.wifiName ?? "");
  const [wifiPassword, setWifiPassword] = useState(branch.wifiPassword ?? "");
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = { phone: phone.trim() || null, whatsapp: whatsapp.trim() || null, hoursEn: hoursEn.trim() || null, hoursAr: hoursAr.trim() || null, wifiName: wifiName.trim() || null, wifiPassword: wifiName.trim() ? wifiPassword.trim() || null : null };
    if (await run(() => api("PATCH", `/branches/${branch.id}`, body))) onDone();
  };
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("Guest contact")}>
        <h2>{t("Guest contact for {branch}", { branch: nm(branch) })}</h2>
        <p className="muted small">{t("Shown on the menu when nothing is available right now (outside menu hours, say). Leave both empty to show the brand's phone and WhatsApp from the design instead.")}</p>
        <div className="grid-2">
          <label>
            {t("Phone")}
            <input type="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+20 100 123 4567" />
          </label>
          <label>
            {t("WhatsApp")}
            <input type="tel" dir="ltr" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="+20 100 123 4567" />
          </label>
        </div>
        <h3>{t("Opening hours and Wi-Fi")}</h3>
        <p className="muted small">{t("Shown near the end of the menu. Leave a field empty to hide it. Guests see changes after the next publish.")}</p>
        <div className="grid-2">
          <label>
            {t("Opening hours (English)")}
            <input value={hoursEn} maxLength={200} onChange={(e) => setHoursEn(e.target.value)} placeholder="Daily 12 pm – 2 am" />
          </label>
          <label>
            {t("Opening hours (Arabic)")}
            <input dir="rtl" lang="ar" value={hoursAr} maxLength={200} onChange={(e) => setHoursAr(e.target.value)} placeholder="يوميًا من ١٢ ظهرًا حتى ٢ صباحًا" />
          </label>
          <label>
            {t("Wi-Fi network")}
            <input dir="ltr" value={wifiName} maxLength={64} onChange={(e) => setWifiName(e.target.value)} placeholder="SeekhMashwy-Guests" />
          </label>
          <label>
            {t("Wi-Fi password")}
            <input dir="ltr" value={wifiPassword} maxLength={64} disabled={!wifiName.trim()} onChange={(e) => setWifiPassword(e.target.value)} placeholder={t("Optional")} />
          </label>
        </div>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t("Save")}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Rename a branch in English and Arabic. Its QR codes and links stay the same; guests see the new name with the next publish. */
function RenameBranch({ branch, onClose, onDone }: { branch: Branch; onClose: () => void; onDone: () => void }) {
  const [nameEn, setNameEn] = useState(branch.nameEn);
  const [nameAr, setNameAr] = useState(branch.nameAr);
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api("PATCH", `/branches/${branch.id}`, { nameEn: nameEn.trim(), nameAr: nameAr.trim() }))) onDone();
  };
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("Rename branch")}>
        <h2>{t("Rename {branch}", { branch: nm(branch) })}</h2>
        <p className="muted small">{t("Its QR codes and menu link stay the same. Guests see the new name after the branch's next publish.")}</p>
        <div className="grid-2">
          <label>
            {t("Name (English)")}
            <input value={nameEn} maxLength={80} required onChange={(e) => setNameEn(e.target.value)} />
          </label>
          <label>
            {t("Name (Arabic)")}
            <input dir="rtl" lang="ar" value={nameAr} maxLength={80} required onChange={(e) => setNameAr(e.target.value)} />
          </label>
        </div>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy || !nameEn.trim() || !nameAr.trim()}>
            {t("Save")}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Guests order delivery or pickup from the branch's menu link (cash on delivery). Takes effect at once, no publish needed. */
function OnlineOrdering({ branch, onClose, onDone }: { branch: Branch; onClose: () => void; onDone: (on: boolean) => void }) {
  const [on, setOn] = useState<boolean | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => {
    void run(async () => setOn((await api<{ on: boolean }>("GET", `/orders/online/${branch.id}`)).on));
  }, [branch.id, run]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (on !== null && (await run(() => api("PUT", `/orders/online/${branch.id}`, { on })))) onDone(on);
  };
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("Online ordering")}>
        <h2>{t("Online ordering for {branch}", { branch: nm(branch) })}</h2>
        <p className="muted small">{t("Guests order from the branch's menu link and pay cash on delivery. Prices come from the branch's published menu. Table QR codes stay for browsing only.")}</p>
        <label className="check">
          <input type="checkbox" checked={!!on} disabled={on === null} onChange={(e) => setOn(e.target.checked)} />
          <span>{t("Take online orders")}</span>
        </label>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy || on === null}>
            {t("Save")}
          </button>
        </div>
      </form>
    </div>
  );
}
