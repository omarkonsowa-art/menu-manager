import { Select } from "../Select";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, type Branch } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Notice, useAction } from "../ui";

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
  const [done, setDone] = useState<{ text: string; branchId?: string } | null>(null);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Branches</h1>
          <p className="muted">{brand?.nameEn}: each branch chooses which dishes it sells and can set its own prices.</p>
        </div>
        {can("branch.manage") && (
          <button className="primary" onClick={() => setCloning(true)}>
            New branch
          </button>
        )}
      </div>
      {done && (
        <Notice kind="success">
          {done.text}{" "}
          {done.branchId && (
            <>
              <Link to={`/branches/${done.branchId}/menu`}>Check its dishes</Link> or <Link to={`/branches/${done.branchId}/publish`}>publish it</Link>.
            </>
          )}
        </Notice>
      )}
      {brandBranches.length === 0 && <p className="card muted">No branches yet. Add the first one to get its QR code and menu link.</p>}
      <table className="table card" hidden={brandBranches.length === 0}>
        <thead>
          <tr>
            <th>Branch</th>
            <th>Address in links</th>
            <th>Guest contact and info</th>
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
              <td className="muted small">{[b.phone && `Phone ${b.phone}`, b.whatsapp && `WhatsApp ${b.whatsapp}`, (b.hoursEn || b.hoursAr) && "Hours", b.wifiName && "Wi-Fi"].filter(Boolean).join(" · ") || "None"}</td>
              <td className="actions">
                {can("branch.manage") && (
                  <button className="ghost" onClick={() => setContactOf(b)}>
                    Edit contact and info
                  </button>
                )}
                {can("branch.assign") && brandBranches.length > 1 && (
                  <button className="ghost" onClick={() => setCopyTo(b)}>
                    Copy setup from another branch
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
            setDone({ text, branchId });
            await reload();
          }}
        />
      )}
      {contactOf && (
        <EditContact
          branch={contactOf}
          onClose={() => setContactOf(null)}
          onDone={async () => {
            setDone({ text: `${contactOf.nameEn}'s contact is saved. Guests see it after the branch's next publish.`, branchId: contactOf.id });
            setContactOf(null);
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
          `${fresh.nameEn} is ready with ${fresh.dishes} dish${fresh.dishes === 1 ? "" : "es"} from the catalog. It has its own QR code, and guests see nothing until it's published.`,
          fresh.id,
        );
      return;
    }
    const r = await run(() =>
      api<{ id: string; nameEn: string; dishes: number; branchPrices: number }>("POST", `/brands/${brandId}/branches/clone`, { nameEn: nameEn.trim(), nameAr: nameAr.trim(), slug, copyFrom, prices }),
    );
    if (r) {
      const source = from.find((b) => b.id === copyFrom)?.nameEn ?? "the other branch";
      onDone(
        `${r.nameEn} is set up like ${source}: ${r.dishes} dishes${prices ? ` and ${r.branchPrices} branch price${r.branchPrices === 1 ? "" : "s"}` : ""}. It has its own QR code, and guests see nothing until it's published.`,
        r.id,
      );
    }
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label="New branch">
        <h2>New branch</h2>
        <div className="grid-2">
          <label>
            Name (English)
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
          Address in links
          <input
            value={slug}
            required
            pattern="[a-z0-9\-]{1,60}"
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
          />
          <small className="muted">Lowercase letters, numbers and dashes.</small>
        </label>
        <label>
          Set it up like
          <Select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} disabled={!can("branch.assign")}>
            <option value="">Every dish in the catalog, master prices</option>
            {can("branch.assign") && from.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameEn}
              </option>
            ))}
          </Select>
        </label>
        <label className="check" hidden={!copyFrom}>
          <input type="checkbox" checked={prices} disabled={!can("branch.price.edit")} onChange={(e) => setPrices(e.target.checked)} />
          <span>Copy its branch prices too</span>
        </label>
        <p className="muted small">
          {copyFrom ? "The new branch sells the same dishes, with the same sold-out states." : "Dishes added to the catalog later can be switched on per branch."} Nothing is published.
        </p>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Creating…" : "Create branch"}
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
    if (r) onDone(`${to.nameEn} now sells the same ${r.dishes} dishes as ${source?.nameEn}${prices ? `, with ${r.branchPrices} branch price${r.branchPrices === 1 ? "" : "s"}` : ""}. Guests see it after ${to.nameEn} publishes.`);
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label="Copy setup">
        <h2>Set up {to.nameEn} like another branch</h2>
        <label>
          Copy from
          <Select value={fromBranchId} onChange={(e) => setFromBranchId(e.target.value)}>
            {from.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameEn}
              </option>
            ))}
          </Select>
        </label>
        <label className="check">
          <input type="checkbox" checked={prices} disabled={!can("branch.price.edit")} onChange={(e) => setPrices(e.target.checked)} />
          <span>Copy its branch prices too</span>
        </label>
        <Notice kind="warning">
          This replaces which dishes {to.nameEn} sells{prices ? " and its branch prices" : ""} in the draft. Guests keep seeing the current menu until it's published.
        </Notice>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !fromBranchId}>
            {busy ? "Copying…" : "Copy setup"}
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
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label="Guest contact">
        <h2>Guest contact for {branch.nameEn}</h2>
        <p className="muted small">Shown on the menu when nothing is available right now (outside menu hours, say). Leave both empty to show the brand's phone and WhatsApp from the design instead.</p>
        <div className="grid-2">
          <label>
            Phone
            <input type="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+20 100 123 4567" />
          </label>
          <label>
            WhatsApp
            <input type="tel" dir="ltr" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="+20 100 123 4567" />
          </label>
        </div>
        <h3>Opening hours and Wi-Fi</h3>
        <p className="muted small">Shown near the end of the menu. Leave a field empty to hide it. Guests see changes after the next publish.</p>
        <div className="grid-2">
          <label>
            Opening hours (English)
            <input value={hoursEn} maxLength={200} onChange={(e) => setHoursEn(e.target.value)} placeholder="Daily 12 pm – 2 am" />
          </label>
          <label>
            Opening hours (Arabic)
            <input dir="rtl" lang="ar" value={hoursAr} maxLength={200} onChange={(e) => setHoursAr(e.target.value)} placeholder="يوميًا من ١٢ ظهرًا حتى ٢ صباحًا" />
          </label>
          <label>
            Wi-Fi network
            <input dir="ltr" value={wifiName} maxLength={64} onChange={(e) => setWifiName(e.target.value)} placeholder="SeekhMashwy-Guests" />
          </label>
          <label>
            Wi-Fi password
            <input dir="ltr" value={wifiPassword} maxLength={64} disabled={!wifiName.trim()} onChange={(e) => setWifiPassword(e.target.value)} placeholder="Optional" />
          </label>
        </div>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
