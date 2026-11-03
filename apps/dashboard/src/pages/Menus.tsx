import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, get, type Catalog, type MenuRecord } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { Bilingual, Loading, Notice, useAction, useLoad } from "../ui";
import { lname } from "../branchModel";
import { nm, t, tn, tx } from "../i18n";
import { useSectionFind } from "../SectionFind";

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
    if (!(await ask({ title: t("Retire \"{name}\"?", { name: nm(m) }), body: t("Every branch drops it at its next publish."), confirmLabel: t("Retire menu"), danger: true }))) return;
    if (await run(() => api("POST", `/menus/${m.id}/archive`))) {
      setSaved(t("Retired \"{name}\". Branches stop showing it when they next publish.", { name: nm(m) }));
      await menus.reload();
    }
  };

  if (menus.error || catalog.error) return <Notice kind="error">{menus.error ?? catalog.error}</Notice>;
  if (!menus.data || !catalog.data) return <Loading what={t("menus")} />;
  const sectionName = new Map(catalog.data.categories.map((c) => [c.id, lname(c.name)]));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Menus")}</h1>
          <p className="muted">
            {firstBranch
              ? tx("{brand}: group sections into menus such as Breakfast or Ramadan. Each branch picks which menus it runs and at what hours on {link}. A branch without menus shows every section all day.", {
                  brand: nm(brand),
                  link: <Link to={`/branches/${firstBranch.id}/schedule`}>{t("Menus & Scheduling")}</Link>,
                })
              : t("{brand}: group sections into menus such as Breakfast or Ramadan. Each branch picks which menus it runs and at what hours. A branch without menus shows every section all day.", { brand: nm(brand) })}
          </p>
        </div>
        {can("menu.edit") && (
          <button className="primary" onClick={() => setEditing("new")}>
            {t("New menu")}
          </button>
        )}
      </div>
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{error}</Notice>
      {menus.data.length === 0 ? (
        <p className="card muted">{t("No menus yet. Guests see the whole catalog all day.")}</p>
      ) : (
        <table className="table card">
          <thead>
            <tr>
              <th>{t("Menu")}</th>
              <th>{t("Sections")}</th>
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
                  <small className="muted">{m.categoryIds.map((id) => sectionName.get(id) ?? t("Removed section")).join(", ")}</small>
                </td>
                <td className="actions">
                  {can("menu.edit") && (
                    <>
                      <button className="ghost" onClick={() => setEditing(m)}>
                        {t("Edit")}
                      </button>
                      <button className="ghost" disabled={busy} onClick={() => void archive(m)}>
                        {t("Retire")}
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
  const sectionFind = useSectionFind(sections, chosen);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Keep the catalog's section order so guests see sections in the usual order. Sections removed
    // from the catalog since the menu was saved drop out here.
    const categoryIds = sections.map((s) => s.id).filter((id) => chosen.includes(id));
    if (!categoryIds.length) return setError(t("Choose at least one section."));
    const body = { nameEn: nameEn.trim(), nameAr: nameAr.trim(), categoryIds };
    const ok = await run(() => (menu ? api("PATCH", `/menus/${menu.id}`, body) : api("POST", `/brands/${brandId}/menus`, body)));
    if (ok) onSaved(t("Saved \"{name}\". Branches running it show the change after they publish.", { name: nm(body) }));
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={menu ? t("Edit menu") : t("New menu")}>
        <h2>{menu ? t("Edit menu") : t("New menu")}</h2>
        <div className="grid-2">
          <label>
            {t("Name (English)")}
            <input value={nameEn} onChange={(e) => setNameEn(e.target.value)} placeholder="Breakfast" />
          </label>
          <label>
            الاسم (عربي)
            <input dir="rtl" lang="ar" value={nameAr} onChange={(e) => setNameAr(e.target.value)} placeholder="الفطار" />
          </label>
        </div>
        <div>
          <p className="label">{t("Sections in this menu ({n})", { n: chosen.length })}</p>
          {sectionFind.box}
          <div className="check-list">
            {sectionFind.shown.map((s) => (
              <label key={s.id} className="check">
                <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => toggle(s.id)} />
                <Bilingual en={s.name.en} ar={s.name.ar} />
                <small className="muted">{tn(s.productIds.length, "{n} dish", "{n} dishes")}</small>
              </label>
            ))}
          </div>
        </div>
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
