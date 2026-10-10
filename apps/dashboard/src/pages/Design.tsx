import { Select } from "../Select";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { designTokens, fontById, fontsUrl, PALETTE_KEYS, type Palette } from "@menu/core";
import { renderMenu } from "@menu/guest/src/render";
import { ApiError, api, get, type Branding, type DesignDraft, type DesignLibrary, type DesignState, type DraftPreview, type Layout } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { Loading, Notice, useAction, useLoad } from "../ui";

/** Plain names for each color, in the order staff think about them. */
const COLOR_LABELS: Record<keyof Palette, string> = {
  bg: "Page background",
  surface: "Cards and search box",
  ink: "Main text",
  muted: "Secondary text",
  line: "Dividers",
  accent: "Accent (links, prices on offer)",
  accentSoft: "Accent, soft",
  onAccent: "Text on accent",
  highlight: "Highlight (banner, Order button)",
  onHighlight: "Text on highlight",
  deep: "Header band",
  onDeep: "Text on header band",
  deepMuted: "Quiet text on header band",
  sold: "Sold-out text",
  tileA: "Photo placeholder, dark",
  tileB: "Photo placeholder, light",
  tileGlyph: "Photo placeholder icon",
  paper: "Order receipt paper",
  rule: "Order receipt lines",
};

const LAYOUT_CHOICES: { key: keyof Layout; label: string; options: Record<string, string> }[] = [
  { key: "card", label: "Dishes", options: { list: "Rows with a photo", grid: "Two-column grid", compact: "Text only" } },
  { key: "sections", label: "Sections", options: { plain: "Plain headings", cards: "Cards", covers: "Cover images" } },
  { key: "header", label: "Header", options: { wordmark: "Brand name", logo: "Logo" } },
  { key: "banner", label: "Top banner", options: { carousel: "Carousel", static: "One banner", none: "None" } },
];

/**
 * The brand's look on the guest menu: template, layout, colors, fonts and shapes. Edits stay in a
 * draft until a branch publishes, or until someone releases the design to branches here.
 */
export function Design() {
  const ask = useConfirm();
  const { brandId } = useParams();
  const { brands } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const library = useLoad(() => get<DesignLibrary>("/design/templates"), []);
  const state = useLoad(() => get<DesignState>(`/brands/${brandId}/design`), [brandId]);
  const [draft, setDraft] = useState<DesignDraft | null>(null);
  const [scheme, setScheme] = useState<"light" | "dark">("light");
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [saved, setSaved] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const { busy, error, setError, run } = useAction();
  const mayEdit = can("branding.edit");

  // What the last save sent, so edits made while it was saving survive the reload after it.
  const sent = useRef<string | null>(null);

  // Local edits start from the saved draft each time it loads.
  useEffect(() => {
    if (state.data) {
      const fresh = state.data.design;
      const wasSent = sent.current;
      sent.current = null;
      setDraft((cur) => (cur && wasSent !== null && JSON.stringify(cur) !== wasSent ? cur : structuredClone(fresh)));
      setWarnings(state.data.warnings);
    }
  }, [state.data]);

  if (state.error || library.error) return <Notice kind="error">{state.error ?? library.error}</Notice>;
  if (!state.data || !library.data || !draft) return <Loading what="the design" />;
  const s = state.data;
  const dirty = JSON.stringify(draft) !== JSON.stringify(s.design);
  const setLayout = (l: Partial<Layout>) => setDraft({ ...draft, layout: { ...draft.layout, ...l } });
  const setBranding = (b: Partial<Branding>) => setDraft({ ...draft, branding: { ...draft.branding, ...b } });
  const setColor = (which: "light" | "dark", key: keyof Palette, value: string) =>
    setBranding({ [which]: { ...(draft.branding[which] ?? draft.branding.light), [key]: value } } as Partial<Branding>);

  const save = async () => {
    setSaved(null);
    sent.current = JSON.stringify(draft);
    try {
      const r = await api<{ revision: number; warnings: string[] }>("PATCH", `/brands/${brandId}/design`, { revision: s.revision, layout: draft.layout, branding: draft.branding });
      setWarnings(r.warnings);
      setSaved("Saved to the draft. Guests see it after a branch publishes or you release the design below.");
      await state.reload();
    } catch (e) {
      sent.current = null;
      setError(e instanceof ApiError && e.status === 409 ? `${e.message} Your unsaved changes are still on screen.` : e instanceof Error ? e.message : String(e));
    }
  };

  const useTemplate = async (key: string, adoptBranding: boolean) => {
    if (dirty && !(await ask({ title: "Switch template?", body: "Switching template discards your unsaved changes.", confirmLabel: "Switch template", danger: true }))) return;
    const r = await run(() => api("POST", `/brands/${brandId}/design/template`, { revision: s.revision, template: key, adoptBranding }));
    if (r) {
      setSaved(adoptBranding ? "Template switched, with its colors and fonts." : "Template switched. Your colors and fonts are kept.");
      await state.reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Media &amp; Design</h1>
          <p className="muted">{brand?.nameEn}: how the guest menu looks. Changes stay in the draft until they're released or a branch publishes.</p>
        </div>
        {mayEdit && (
          <div className="row-end">
            {dirty && (
              <button className="ghost" onClick={() => setDraft(structuredClone(s.design))}>
                Undo changes
              </button>
            )}
            <button className="primary" disabled={!dirty || busy} onClick={() => void run(save)}>
              {busy ? "Saving…" : "Save design"}
            </button>
          </div>
        )}
      </div>
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{error}</Notice>
      {s.problems.length > 0 && <Notice kind="error">{s.problems.join(" ")}</Notice>}
      {warnings.length > 0 && (
        <Notice kind="warning">
          <ul className="problems">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </Notice>
      )}

      <div className="publish-grid">
        <fieldset className="stack plain-fieldset" disabled={!mayEdit}>
          <section className="card">
            <h2>Template</h2>
            <div className="templates">
              {library.data.templates.map((t) => (
                <div key={t.key} className={`template${draft.template === t.key ? " on" : ""}`}>
                  <MiniSwatch palette={t.branding.light} />
                  <strong>{t.name.en}</strong>
                  <small className="muted">{t.description}</small>
                  {draft.template === t.key ? (
                    <span className="pill ok">In use</span>
                  ) : (
                    <div className="row-end">
                      <button className="ghost" onClick={() => void useTemplate(t.key, true)}>
                        Use with its colors
                      </button>
                      <button onClick={() => void useTemplate(t.key, false)}>Use, keep my colors</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <h2>Layout</h2>
            <div className="grid-2">
              {LAYOUT_CHOICES.map((c) => (
                <label key={c.key}>
                  {c.label}
                  <Select value={draft.layout[c.key]} onChange={(e) => setLayout({ [c.key]: e.target.value } as Partial<Layout>)}>
                    {Object.entries(c.options).map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </label>
              ))}
            </div>
          </section>

          <section className="card">
            <h2>Type and shapes</h2>
            <div className="grid-2">
              {(["display", "body"] as const).map((role) => (
                <label key={role}>
                  {role === "display" ? "Headings font" : "Text font"}
                  <Select value={draft.branding.fonts[role]} onChange={(e) => setBranding({ fonts: { ...draft.branding.fonts, [role]: e.target.value } })}>
                    {library.data!.fonts
                      .filter((f) => f.role === "both" || f.role === role)
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.family}
                        </option>
                      ))}
                  </Select>
                </label>
              ))}
              <label>
                Text size ({Math.round(draft.branding.typeScale * 100)}%)
                <input type="range" min={0.9} max={1.2} step={0.05} value={draft.branding.typeScale} onChange={(e) => setBranding({ typeScale: Number(e.target.value) })} />
              </label>
              <label>
                Corner roundness ({draft.branding.radius}px)
                <input type="range" min={0} max={28} step={1} value={draft.branding.radius} onChange={(e) => setBranding({ radius: Number(e.target.value) })} />
              </label>
              <label>
                Buttons
                <Select value={draft.branding.buttonShape} onChange={(e) => setBranding({ buttonShape: e.target.value as Branding["buttonShape"] })}>
                  <option value="pill">Pill</option>
                  <option value="rounded">Rounded</option>
                  <option value="square">Square</option>
                </Select>
              </label>
              <label>
                Shadows
                <Select value={draft.branding.shadow} onChange={(e) => setBranding({ shadow: e.target.value as Branding["shadow"] })}>
                  <option value="none">None</option>
                  <option value="soft">Soft</option>
                  <option value="deep">Deep</option>
                </Select>
              </label>
            </div>
          </section>

          <section className="card">
            <h2>Colors</h2>
            <div className="grid-2">
              <label>
                Light or dark
                <Select
                  value={draft.branding.colorScheme}
                  onChange={(e) => {
                    const colorScheme = e.target.value as Branding["colorScheme"];
                    setBranding({ colorScheme, dark: colorScheme === "light" ? draft.branding.dark : (draft.branding.dark ?? structuredClone(draft.branding.light)) });
                  }}
                >
                  <option value="auto">Follow the guest's phone</option>
                  <option value="light">Always light</option>
                  <option value="dark">Always dark</option>
                </Select>
              </label>
            </div>
            <div className="tabs" role="tablist">
              <button className={scheme === "light" ? "on" : ""} onClick={() => setScheme("light")} role="tab" aria-selected={scheme === "light"}>
                Light colors
              </button>
              <button className={scheme === "dark" ? "on" : ""} onClick={() => setScheme("dark")} role="tab" aria-selected={scheme === "dark"}>
                Dark colors
              </button>
            </div>
            {scheme === "dark" && !draft.branding.dark ? (
              <div className="stack">
                <p className="muted">No dark colors, so the menu always shows light.</p>
                <div>
                  <button onClick={() => setBranding({ dark: structuredClone(draft.branding.light) })}>Add dark colors</button>
                </div>
              </div>
            ) : (
              <div className="colors">
                {PALETTE_KEYS.map((k) => {
                  const value = (draft.branding[scheme] ?? draft.branding.light)[k];
                  return (
                    <label key={k} className="color">
                      <input type="color" value={value} onChange={(e) => setColor(scheme, k, e.target.value.toUpperCase())} />
                      <span>
                        {COLOR_LABELS[k]}
                        <small className="muted block">{value}</small>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            {scheme === "dark" && draft.branding.dark && draft.branding.colorScheme === "light" && (
              <button className="ghost" onClick={() => setBranding({ dark: null })}>
                Remove dark colors
              </button>
            )}
          </section>

          <section className="card">
            <h2>Logo, background and links</h2>
            <div className="grid-2">
              <label>
                Logo image link (https)
                <input type="url" value={draft.branding.logoUrl?.startsWith("/media/") ? "" : (draft.branding.logoUrl ?? "")} onChange={(e) => setBranding({ logoUrl: e.target.value.trim() || null })} placeholder={draft.branding.logoUrl?.startsWith("/media/") ? "Uploaded logo" : "https://…"} />
              </label>
              <label>
                Or upload the logo (PNG, JPG or WebP, up to 2 MB)
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={busy}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    const form = new FormData();
                    form.append("logo", file);
                    const r = await run(() => api<{ logoUrl: string }>("POST", `/brands/${brandId}/logo`, form));
                    if (r) setDraft({ ...draft, layout: { ...draft.layout, header: "logo" }, branding: { ...draft.branding, logoUrl: r.logoUrl } });
                  }}
                />
              </label>
              <label>
                Page background
                <Select
                  value={draft.branding.background.kind}
                  onChange={(e) => setBranding({ background: e.target.value === "image" ? { kind: "image", imageUrl: "" } : { kind: e.target.value as "plain" | "paper" } })}
                >
                  <option value="plain">Plain</option>
                  <option value="paper">Paper texture</option>
                  <option value="image">An image</option>
                </Select>
              </label>
              {draft.branding.background.kind === "image" && (
                <label>
                  Background image link (https)
                  <input type="url" value={draft.branding.background.imageUrl} onChange={(e) => setBranding({ background: { kind: "image", imageUrl: e.target.value.trim() } })} />
                </label>
              )}
              {(["instagram", "facebook", "tiktok", "whatsapp", "phone", "website"] as const).map((k) => (
                <label key={k}>
                  {k === "whatsapp" ? "WhatsApp" : k === "tiktok" ? "TikTok" : k[0]!.toUpperCase() + k.slice(1)}
                  <input value={draft.branding.social[k] ?? ""} onChange={(e) => setBranding({ social: { ...draft.branding.social, [k]: e.target.value.trim() || undefined } })} />
                </label>
              ))}
            </div>
          </section>

          <section className="card">
            <h2>Note at the end of the menu</h2>
            <p className="muted small">One short line under every branch menu, for example about taxes and service. Leave both empty to show nothing.</p>
            <div className="grid-2">
              {(["en", "ar"] as const).map((l) => (
                <label key={l}>
                  {l === "en" ? "English" : "Arabic"}
                  <input
                    dir={l === "ar" ? "rtl" : "ltr"}
                    lang={l}
                    maxLength={300}
                    value={draft.branding.note?.[l] ?? ""}
                    placeholder={l === "en" ? "Prices include 14% VAT and 12% service charge." : "الأسعار تشمل ضريبة القيمة المضافة ١٤٪ وخدمة ١٢٪."}
                    onChange={(e) => {
                      const note = { en: draft.branding.note?.en ?? "", ar: draft.branding.note?.ar ?? "", [l]: e.target.value };
                      setBranding({ note: note.en.trim() || note.ar.trim() ? note : undefined });
                    }}
                  />
                </label>
              ))}
            </div>
          </section>

          <section className="card">
            <h2>Guest features</h2>
            {(
              [
                ["search", "Search", "Guests can search dishes by name or description."],
                ["order", "Order list (طلبي)", "Guests can save dishes, with sizes and quantities, to show their waiter. Nothing is sent to the kitchen."],
              ] as const
            ).map(([k, label, hint]) => (
              <label className="check" key={k}>
                <input type="checkbox" checked={draft.branding.features?.[k] !== false} onChange={(e) => setBranding({ features: { ...draft.branding.features, [k]: e.target.checked } })} />
                <span>
                  {label}
                  <span className="muted small"> · {hint}</span>
                </span>
              </label>
            ))}
            <p className="muted small">Both are on unless you switch them off. Guests see the change when a branch publishes or you release the design.</p>
          </section>
        </fieldset>

        <section className="preview">
          <div className="preview-head">
            <h2>Preview</h2>
            <div className="segmented" role="group" aria-label="Preview language">
              <button className={lang === "ar" ? "on" : ""} aria-pressed={lang === "ar"} onClick={() => setLang("ar")}>
                العربية
              </button>
              <button className={lang === "en" ? "on" : ""} aria-pressed={lang === "en"} onClick={() => setLang("en")}>
                English
              </button>
            </div>
          </div>
          <MenuPreview brandId={brandId!} draft={draft} scheme={scheme} lang={lang} fallback={<ThemePreview draft={draft} scheme={scheme} lang={lang} brandName={lang === "ar" ? (brand?.nameAr ?? "") : (brand?.nameEn ?? "")} />} />
          <p className="muted small">Updates as you edit, before saving. Showing {scheme} colors.</p>
          <Release brandId={brandId!} state={s} dirty={dirty} onDone={() => void state.reload()} />
        </section>
      </div>
    </>
  );
}

function MiniSwatch({ palette }: { palette: Palette }) {
  return (
    <span className="swatch" aria-hidden>
      {[palette.deep, palette.highlight, palette.bg, palette.accent, palette.ink].map((c, i) => (
        <span key={i} style={{ background: c }} />
      ))}
    </span>
  );
}

/**
 * The real guest page of one of the brand's branches, drawn with the unsaved design, so the preview
 * shows the brand's own dishes, banners and logo exactly as guests will. Falls back to the sample
 * phone when the brand has no branch this person can open.
 */
function MenuPreview({ brandId, draft, scheme, lang, fallback }: { brandId: string; draft: DesignDraft; scheme: "light" | "dark"; lang: "ar" | "en"; fallback: ReactNode }) {
  const { branches } = useOrg();
  const branchId = branches.find((b) => b.brandId === brandId)?.id;
  const menu = useLoad(() => (branchId ? get<DraftPreview>(`/branches/${branchId}/preview`) : Promise.resolve(null)), [branchId]);
  // Redraw once a slider or color picker settles, not on every step of the drag.
  const [shown, setShown] = useState(draft);
  useEffect(() => {
    const t = setTimeout(() => setShown(draft), 250);
    return () => clearTimeout(t);
  }, [draft]);
  const html = useMemo(() => {
    const m = menu.data;
    if (!m) return "";
    const base = m.brand.design ?? { version: 1 as const, banners: [] };
    // The iframe follows the dashboard's own light or dark setting, so pin the scheme being edited.
    const branding = { ...shown.branding, colorScheme: scheme === "dark" && shown.branding.dark ? ("dark" as const) : ("light" as const) };
    const snap = { ...m, brand: { ...m.brand, design: { ...base, template: shown.template, layout: shown.layout, branding } } };
    return renderMenu(snap, lang, "preview", m.view ? new Date(m.view.at) : new Date()).replace("</head>", "<style>.lang{visibility:hidden}</style></head>");
  }, [menu.data, shown, scheme, lang]);
  if (!branchId || menu.error) return <>{fallback}</>;
  return <div className="phone">{html ? <iframe title="Design preview" srcDoc={html} sandbox="allow-scripts" /> : <Loading />}</div>;
}

const SAMPLE = {
  ar: { branch: "الفرع الرئيسي", banner: "عرض الغداء", bannerMeta: "خصم ٢٠٪ يوميًا ١٢–٥", search: "ابحث في القائمة", chips: ["الأكثر طلبًا", "مشويات", "حلويات"], section: "مشويات", dishes: [["كفتة مشوية", "١٤٠"], ["ريش ضاني", "٣٢٠"]], order: "طلبي", add: "أضف" },
  en: { branch: "Main branch", banner: "Lunch deal", bannerMeta: "20% off daily 12–5", search: "Search the menu", chips: ["Popular", "Grills", "Desserts"], section: "Grills", dishes: [["Grilled kofta", "140"], ["Lamb chops", "320"]], order: "Order", add: "Add" },
};

/** A small phone showing the theme's colors, fonts and shapes on sample content. */
function ThemePreview({ draft, scheme, lang, brandName }: { draft: DesignDraft; scheme: "light" | "dark"; lang: "ar" | "en"; brandName: string }) {
  const tokens = useMemo(() => designTokens(draft, scheme), [draft, scheme]);
  const href = useMemo(() => fontsUrl(draft), [draft]);
  useEffect(() => {
    // Load the chosen fonts once each; the preview names them in its CSS variables.
    if (document.querySelector(`link[data-font-href="${CSS.escape(href)}"]`)) return;
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = href;
    l.dataset.fontHref = href;
    document.head.append(l);
  }, [href]);
  const t = SAMPLE[lang];
  const L = draft.layout;
  const name = brandName || fontById(draft.branding.fonts.display)?.family || "";
  return (
    <div className="phone">
      <div className={`theme theme-${L.card} sections-${L.sections}${draft.branding.background.kind === "paper" ? " paper" : ""}`} style={tokens as CSSProperties} dir={lang === "ar" ? "rtl" : "ltr"} lang={lang}>
        <header className="t-head">
          {L.header === "logo" && draft.branding.logoUrl ? <img src={logoSrc(draft.branding.logoUrl)} alt="" /> : <strong className="t-display">{name}</strong>}
          <small>{t.branch}</small>
        </header>
        {L.banner !== "none" && (
          <div className="t-banner">
            <strong className="t-display">{t.banner}</strong>
            <small>{t.bannerMeta}</small>
          </div>
        )}
        <div className="t-search">{t.search}</div>
        <div className="t-chips">
          {t.chips.map((c, i) => (
            <span key={c} className={i === 0 ? "on" : ""}>
              {c}
            </span>
          ))}
        </div>
        <h3 className="t-section t-display">{t.section}</h3>
        <div className="t-dishes">
          {t.dishes.map(([n, price], i) => (
            <div key={n} className="t-dish">
              {L.card !== "compact" && <span className="t-tile" />}
              <span className="t-text">
                <strong>{n}</strong>
                <span className="t-price">
                  {i === 0 && <s>{lang === "ar" ? "١٧٥" : "175"}</s>} {price}
                </span>
              </span>
              <span className="t-add">+ {t.add}</span>
            </div>
          ))}
        </div>
        <div className="t-bar">
          <span className="t-order">{t.order}</span>
        </div>
      </div>
    </div>
  );
}

/** Send the saved design to branches now, without the rest of their drafts. */
/** An uploaded logo lives on the guest site; the dashboard reads the same file through the API. */
const logoSrc = (url: string) => (url.startsWith("/media/") ? `/api${url}` : url);

function Release({ brandId, state, dirty, onDone }: { brandId: string; state: DesignState; dirty: boolean; onDone: () => void }) {
  const { can } = useSession();
  const { branches } = useOrg();
  const [chosen, setChosen] = useState<string[]>(state.branches.filter((b) => b.published && !b.upToDate).map((b) => b.branchId));
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const release = async () => {
    const r = await run(() => api<{ results: { branchId: string; status: string }[] }>("POST", `/brands/${brandId}/design/release`, { branchIds: chosen }));
    if (r) {
      const n = r.results.filter((x) => x.status === "published").length;
      const never = r.results.filter((x) => x.status === "never_published").length;
      setDone(`Released to ${n} ${n === 1 ? "branch" : "branches"}.${never ? ` ${never} not yet published, so they'll get it at their first publish.` : ""}`);
      onDone();
    }
  };
  if (!can("publish")) return null;
  return (
    <section className="card release">
      <h2>Release to guests</h2>
      <p className="muted small">Sends the saved design and banners to these branches now. Prices and dishes waiting in their drafts stay unpublished.</p>
      {state.branches.map((b) => (
        <label key={b.branchId} className="check">
          <input type="checkbox" checked={chosen.includes(b.branchId)} onChange={() => setChosen((c) => (c.includes(b.branchId) ? c.filter((x) => x !== b.branchId) : [...c, b.branchId]))} />
          {b.name.en || branches.find((x) => x.id === b.branchId)?.nameEn}
          {b.upToDate ? <span className="pill ok">Up to date</span> : b.published ? <span className="pill warn">Older design</span> : <span className="pill">Not published</span>}
        </label>
      ))}
      {dirty && <Notice kind="warning">Save your changes first. Only the saved design is released.</Notice>}
      <Notice kind="success">{done}</Notice>
      <Notice kind="error">{error}</Notice>
      <div className="row-end">
        <Link to={`/brands/${brandId}/banners`}>Banners</Link>
        <button className="primary" disabled={busy || dirty || !chosen.length || !state.saved} onClick={() => void release()}>
          {busy ? "Releasing…" : "Release design"}
        </button>
      </div>
    </section>
  );
}
