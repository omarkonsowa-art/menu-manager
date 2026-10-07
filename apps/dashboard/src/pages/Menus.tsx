import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, get, type Catalog, type MenuRecord } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { Bilingual, Loading, Notice, useAction, useLoad } from "../ui";

/**
 * Brand menus: named sets of sections, such as Breakfast or Ramadan. Each branch chooses which
 * menus it runs and when, on its own Menus & Scheduling screen.
 */
export function Menus() {
  const ask = useConfirm();
  const { brandId } = useParams();
  const { brands, branches } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const menus = useLoad(() => get<MenuRecord[]>(`/brands/${brandId}/menus`), [brandId]);
  const catalog = useLoad(() => get<Catalog>(`/brands/${brandId}/catalog`), [brandId]);
  const [editing, setEditing] = useState<MenuRecord | "new" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const firstBranch = branches.find((b) => b.brandId === brandId);

  const archive = async (m: MenuRecord) => {
    if (!(await ask({ title: `Retire "${m.nameEn || m.nameAr}"?`, body: "Every branch drops it at its next publish.", confirmLabel: "Retire menu", danger: true }))) return;
    if (await run(() => api("POST", `/menus/${m.id}/archive`))) {
      setSaved(`Retired "${m.nameEn || m.nameAr}". Branches stop showing it when they next publish.`);
      await menus.reload();
    }
  };

  if (menus.error || catalog.error) return <Notice kind="error">{menus.error ?? catalog.error}</Notice>;
  if (!menus.data || !catalog.data) return <Loading what="menus" />;
  const sectionName = new Map(catalog.data.categories.map((c) => [c.id, c.name.en || c.name.ar]));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Menus</h1>
          <p className="muted">
            {brand?.nameEn}: group sections into menus such as Breakfast or Ramadan. Each branch picks which menus it runs and at what hours
            {firstBranch && (
              <>
                {" "}
                on <Link to={`/branches/${firstBranch.id}/schedule`}>Menus &amp; Scheduling</Link>
              </>
            )}
            . A branch without menus shows every section all day.
          </p>
        </div>
        {can("menu.edit") && (
          <button className="primary" onClick={() => setEditing("new")}>
            New menu
          </button>
        )}
      </div>
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{error}</Notice>
      {menus.data.length === 0 ? (
        <p className="card muted">No menus yet. Guests see the whole catalog all day.</p>
      ) : (
        <table className="table card">
          <thead>
            <tr>
              <th>Menu</th>
              <th>Sections</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {menus.data.map((m) => (
              <tr key={m.id}>
                <td>
                  <Bilingual en={m.nameEn} ar={m.nameAr} />
                </td>
                <td>
                  <small className="muted">{m.categoryIds.map((id) => sectionName.get(id) ?? "Removed section").join(", ")}</small>
                </td>
                <td className="actions">
                  {can("menu.edit") && (
                    <>
                      <button className="ghost" onClick={() => setEditing(m)}>
                        Edit
                      </button>
                      <button className="ghost" disabled={busy} onClick={() => void archive(m)}>
                        Retire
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
        <EditMenu
          brandId={brandId!}
          menu={editing === "new" ? null : editing}
          sections={catalog.data.categories}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => {
            setEditing(null);
            setSaved(msg);
            await menus.reload();
          }}
        />
      )}
    </>
  );
}

function EditMenu({ brandId, menu, sections, onClose, onSaved }: { brandId: string; menu: MenuRecord | null; sections: Catalog["categories"]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [nameEn, setNameEn] = useState(menu?.nameEn ?? "");
  const [nameAr, setNameAr] = useState(menu?.nameAr ?? "");
  const [chosen, setChosen] = useState<string[]>(menu?.categoryIds ?? []);
  const { busy, error, setError, run } = useAction();
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Keep the catalog's section order so guests see sections in the usual order. Sections removed
    // from the catalog since the menu was saved drop out here.
    const categoryIds = sections.map((s) => s.id).filter((id) => chosen.includes(id));
    if (!categoryIds.length) return setError("Choose at least one section.");
    const body = { nameEn: nameEn.trim(), nameAr: nameAr.trim(), categoryIds };
    const ok = await run(() => (menu ? api("PATCH", `/menus/${menu.id}`, body) : api("POST", `/brands/${brandId}/menus`, body)));
    if (ok) onSaved(`Saved "${body.nameEn || body.nameAr}". Branches running it show the change after they publish.`);
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={menu ? "Edit menu" : "New menu"}>
        <h2>{menu ? "Edit menu" : "New menu"}</h2>
        <div className="grid-2">
          <label>
            Name (English)
            <input value={nameEn} onChange={(e) => setNameEn(e.target.value)} placeholder="Breakfast" />
          </label>
          <label>
            الاسم (عربي)
            <input dir="rtl" lang="ar" value={nameAr} onChange={(e) => setNameAr(e.target.value)} placeholder="الفطار" />
          </label>
        </div>
        <div>
          <p className="label">Sections in this menu ({chosen.length})</p>
          <div className="check-list">
            {sections.map((s) => (
              <label key={s.id} className="check">
                <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => toggle(s.id)} />
                <Bilingual en={s.name.en} ar={s.name.ar} />
                <small className="muted">{s.productIds.length} dishes</small>
              </label>
            ))}
          </div>
        </div>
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
