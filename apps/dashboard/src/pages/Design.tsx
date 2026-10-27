import { Select } from "../Select";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { arabicFontId, contrastChecks, DEFAULT_SIMPLE, type Components, derivePalettes, designTokens, fontById, fontsUrl, kitSwatches, LOGO_HEIGHT, BRANCH_NAME_SIZE, type KitFonts, PALETTE_KEYS, type Palette, type SimpleColors } from "@menu/core";
import { usePreviewPage } from "../guestPreview";
import { ApiError, api, get, type Branding, type DesignDraft, type DesignLibrary, type BrandKitState, type DesignState, type DraftPreview, type Layout } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { BrandAssets } from "./DesignAssets";
import { ContactLinksCard, MenuFooterCard } from "./DesignContact";
import { DesignHistory, type DesignVersion } from "./DesignHistory";
import { DesignSchedules } from "./DesignSchedules";
import { SurfaceCard } from "./DesignSurface";
import { SectionCoversCard } from "./DesignCovers";
import { LayoutPick } from "./DesignLayoutPick";
import { GuestFeaturesCard } from "./DesignFeatures";
import { MediaLibraryCard } from "./MediaLibrary";
import { cairoInputNow, cairoTime, SCHEDULE_TZ, zonedToUtc } from "./Publish";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { ColorField } from "../ColorPicker";
import { locale, nm, t, tn, tr, trLine, tx } from "../i18n";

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

/** The page's sections, in the order people work through a design. */
const TABS = [
  ["theme", "Theme"],
  ["layout", "Layout"],
  ["typography", "Typography"],
  ["colors", "Colors"],
  ["components", "Components"],
  ["assets", "Brand Assets"],
  ["features", "Guest Features"],
  ["publish", "Publish"],
] as const;
type Tab = (typeof TABS)[number][0];

/** Preview widths: the guest page is drawn at the device's width and scaled to fit. */
const DEVICES = { mobile: { label: "Mobile", width: 390 }, tablet: { label: "Tablet", width: 768 }, desktop: { label: "Desktop", width: 1280 } } as const;
type Device = keyof typeof DEVICES;

const ln = (n: { en: string; ar: string }) => nm({ nameEn: n.en, nameAr: n.ar });

const LAYOUT_CHOICES: { key: keyof Layout; label: string; options: Record<string, string> }[] = [
  { key: "card", label: "Dishes", options: { list: "Rows with a photo", grid: "Two-column grid", compact: "Text only" } },
  { key: "sections", label: "Sections", options: { plain: "Plain headings", cards: "Cards", covers: "Cover images" } },
  { key: "header", label: "Header", options: { wordmark: "Brand name", logo: "Logo", both: "Logo and name" } },
  { key: "banner", label: "Top banner", options: { carousel: "Carousel", static: "One banner", none: "None" } },
];

/**
 * Menu Design: the brand's look on the guest menu (template, layout, colors, fonts and shapes).
 * Edits stay in the design draft. Guests see them only after "Publish design", which makes a new
 * numbered version; publishing a branch's prices or dishes never publishes the draft design.
 */
export function Design() {
  const ask = useConfirm();
  const { brandId } = useParams();
  const { brands } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const library = useLoad(() => get<DesignLibrary>("/design/templates"), []);
  // The brand kit (Branding page): its colours show as swatches in every picker, its fonts first in the font lists.
  const kitState = useLoad(() => get<BrandKitState>(`/brands/${brandId}/brand-kit`), [brandId]);
  const kit = kitState.data?.kit;
  const swatches = kitSwatches(kit);
  const state = useLoad(() => get<DesignState>(`/brands/${brandId}/design`), [brandId]);
  const [draft, setDraft] = useState<DesignDraft | null>(null);
  const { branches } = useOrg();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.some(([k]) => k === params.get("tab")) ? (params.get("tab") as Tab) : "theme";
  const setTab = (t: Tab) => setParams((p) => (p.set("tab", t), p), { replace: true });
  // Light or dark in the preview: the one switch, also flipped by opening a light or dark color.
  const [previewScheme, setPreviewScheme] = useState<"light" | "dark">("light");
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [device, setDevice] = useState<Device>("mobile");
  // The preview draws the brand's first branch: the design is the same at every branch, and the
  // branches it goes to are picked when publishing.
  const shownBranch = branches.find((b) => b.brandId === brandId)?.id;
  const [warnings, setWarnings] = useState<string[]>([]);
  const { busy, error, setError, run } = useAction();
  const mayEdit = can("branding.edit");
  const [compare, setCompare] = useState<"draft" | "live">("draft");
  const [colorModeChoice, setColorMode] = useState<"simple" | "advanced" | null>(null);
  // A theme shown in the preview without applying it.
  const [trying, setTrying] = useState<string | null>(null);
  // A published version shown in the preview from Design history; nothing is applied.
  const [peek, setPeek] = useState<DesignVersion | null>(null);
  useEffect(() => setPeek(null), [tab]);
  const [scheduledKey, setScheduledKey] = useState(0);

  // Undo and redo, kept for this visit. Quick runs of edits (a slider drag, typing) count as one step.
  const [past, setPast] = useState<DesignDraft[]>([]);
  const [future, setFuture] = useState<DesignDraft[]>([]);
  const lastEdit = useRef(0);

  // Autosave: what the last save sent, so edits made while it was saving survive the reload after
  // it; when the draft last saved; and whether a save is on its way.
  const sent = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);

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

  const s = state.data;
  const dirty = !!draft && !!s && JSON.stringify(draft) !== JSON.stringify(s.design);

  const save = async () => {
    if (!draft || !s) return;
    sent.current = JSON.stringify(draft);
    setSaving(true);
    try {
      const r = await api<{ revision: number; warnings: string[] }>("PATCH", `/brands/${brandId}/design`, { revision: s.revision, template: draft.template, layout: draft.layout, branding: draft.branding });
      setWarnings(r.warnings);
      setSavedAt(Date.now());
      setError(null);
      await state.reload();
    } catch (e) {
      sent.current = null;
      setError(e instanceof ApiError && e.status === 409 ? t("{message} Your changes are still on screen.", { message: tr(e.message) }) : e instanceof Error ? tr(e.message) : String(e));
    } finally {
      setSaving(false);
    }
  };

  // Save a moment after the last edit. A save that fails waits for the next edit before trying again.
  useEffect(() => {
    if (!dirty || !mayEdit || saving || error) return;
    const t = setTimeout(() => void save(), 1200);
    return () => clearTimeout(t);
  });

  // The chosen fonts, so samples on this page (the Arabic line, theme cards) show in them.
  const fontHref = draft ? fontsUrl(draft) : null;
  useEffect(() => {
    if (!fontHref || document.querySelector(`link[data-font-href="${CSS.escape(fontHref)}"]`)) return;
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = fontHref;
    l.dataset.fontHref = fontHref;
    document.head.append(l);
  }, [fontHref]);

  if (state.error || library.error) return <Notice kind="error">{state.error ?? library.error}</Notice>;
  if (!s || !library.data || !draft) return <Loading what={t("the design")} />;

  const edit = (next: DesignDraft) => {
    const now = Date.now();
    if (now - lastEdit.current > 700) setPast((p) => [...p.slice(-49), draft]);
    lastEdit.current = now;
    setFuture([]);
    setError(null);
    setDraft(next);
  };
  const undo = () => {
    const prev = past.at(-1);
    if (!prev) return;
    setPast(past.slice(0, -1));
    setFuture([draft, ...future]);
    lastEdit.current = 0;
    setError(null);
    setDraft(prev);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture(future.slice(1));
    setPast([...past, draft]);
    lastEdit.current = 0;
    setError(null);
    setDraft(next);
  };
  const setLayout = (l: Partial<Layout>) => edit({ ...draft, layout: { ...draft.layout, ...l } });
  const setBranding = (b: Partial<Branding>) => edit({ ...draft, branding: { ...draft.branding, ...b } });
  const comp: Components = draft.branding.components ?? {};
  // Defaults are left out, so a design that matches the default look stores no components at all.
  const setComponents = (c: Partial<Components>) => {
    const next: Components = { ...comp, ...c };
    for (const k of Object.keys(next) as (keyof Components)[]) if (next[k] === undefined || next[k] === COMPONENT_DEFAULTS[k]) delete next[k];
    setBranding({ components: Object.keys(next).length ? next : null });
  };
  // Editing one color by hand leaves simple mode: the colors no longer follow the three choices.
  const setColor = (which: "light" | "dark", key: keyof Palette, value: string) =>
    setBranding({ [which]: { ...(draft.branding[which] ?? draft.branding.light), [key]: value }, simple: null } as Partial<Branding>);
  const simple: SimpleColors = draft.branding.simple ?? { ...DEFAULT_SIMPLE, accent: /^#[0-9a-fA-F]{6}$/.test(draft.branding.light.accent) ? draft.branding.light.accent.toUpperCase() : DEFAULT_SIMPLE.accent };
  const setSimple = (next: SimpleColors) => {
    const derived = derivePalettes(next);
    setBranding({ simple: next, light: derived.light, dark: draft.branding.colorScheme === "light" && !draft.branding.dark ? null : derived.dark });
  };
  const toSimple = () => setColorMode("simple");

  const applyTemplate = async (key: string, full: boolean) => {
    const tpl = library.data!.templates.find((x) => x.key === key);
    if (!tpl) return;
    const ok = await ask({
      title: full ? t("Apply the full {name} theme?", { name: ln(tpl.name) }) : t("Apply the {name} layout?", { name: ln(tpl.name) }),
      body: full
        ? t("Changes the layout, colors, fonts and shapes to the theme's. Your logo, links, footer and guest features stay. You can undo this.")
        : t("Changes how dishes, sections, the header and the banner are arranged. Your colors, fonts, shapes and logo stay. You can undo this."),
      confirmLabel: full ? t("Apply full theme") : t("Apply layout"),
    });
    if (!ok) return;
    lastEdit.current = 0;
    setTrying(null);
    const keep = draft.branding;
    edit({
      template: tpl.key,
      layout: { ...tpl.layout },
      branding: full ? { ...structuredClone(tpl.branding), logoUrl: keep.logoUrl, logo: keep.logo, social: keep.social, links: keep.links, footer: keep.footer, note: keep.note, features: keep.features, sectionCovers: keep.sectionCovers } : keep,
    });
  };
  const resetToLive = async () => {
    if (!s.liveDesign) return;
    if (!(await ask({ title: t("Reset the draft to the live design?"), body: t("Your draft goes back to what guests see now. You can still undo this."), confirmLabel: t("Reset draft") }))) return;
    lastEdit.current = 0;
    edit(structuredClone(s.liveDesign));
  };
  const fonts = draft.branding.fonts;
  // Linking only makes sense while the English fonts cover Arabic; an English-only font always
  // leaves Arabic its own picks.
  const englishCoversArabic = !!fontById(fonts.display)?.arabic && !!fontById(fonts.body)?.arabic;
  const linkedFonts = englishCoversArabic && !fonts.displayAr && !fonts.bodyAr;
  // Picking an English-only font keeps the Arabic text in the Arabic font it showed before.
  const setEnglishFont = (role: "display" | "body", id: string) =>
    setBranding({ fonts: { ...fonts, [role]: id, displayAr: arabicFontId(fonts, "display"), bodyAr: arabicFontId(fonts, "body"), ...(fontById(id)?.arabic && linkedFonts ? { displayAr: null, bodyAr: null } : {}) } });
  // The kit's fonts as the design's, when the kit names English ones; Arabic the kit leaves out stays as it is.
  const kitFonts = kit?.fonts.display && kit.fonts.body ? { display: kit.fonts.display, body: kit.fonts.body, displayAr: kit.fonts.displayAr ?? fonts.displayAr ?? null, bodyAr: kit.fonts.bodyAr ?? fonts.bodyAr ?? null } : null;
  const kitFontsApplied = !!kitFonts && (["display", "body"] as const).every((r) => kitFonts[r] === fonts[r] && arabicFontId(kitFonts, r) === arabicFontId(fonts, r));
  const fontName = (id: string) => library.data!.fonts.find((f) => f.id === id)?.family ?? id;
  const fontStack = (id: string) => library.data!.fonts.find((f) => f.id === id)?.stack;
  const colorMode = colorModeChoice ?? (draft.branding.simple ? "simple" : "advanced");
  const tried = trying ? library.data.templates.find((t) => t.key === trying) : undefined;
  const shownDraft: DesignDraft = tried ? { template: tried.key, layout: tried.layout, branding: { ...tried.branding, logoUrl: draft.branding.logoUrl, logo: draft.branding.logo, social: draft.branding.social, links: draft.branding.links, footer: draft.branding.footer, note: draft.branding.note, features: draft.branding.features } } : (peek?.design ?? draft);
  const ago = (at: number) => {
    const sec = Math.round((Date.now() - at) / 1000);
    return sec < 10 ? t("just now") : sec < 60 ? tn(Math.floor(sec / 10) * 10, "{n} second ago", "{n} seconds ago") : sec < 3600 ? tn(Math.floor(sec / 60), "{n} min ago", "{n} mins ago") : t("earlier");
  };
  const draftLine = saving
    ? t("Saving…")
    : error
      ? t("Not saved")
      : dirty
        ? t("Unsaved changes")
        : s.changes.length
          ? savedAt ? tn(s.changes.length, "Draft · {n} change · saved {ago}", "Draft · {n} changes · saved {ago}", { ago: ago(savedAt) }) : tn(s.changes.length, "Draft · {n} change", "Draft · {n} changes")
          : t("Draft matches live");

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">{nm(brand)}</p>
          <h1>{t("Menu Design")}</h1>
          <p className="muted">{t("Brand-wide appearance of the guest menu.")}</p>
          <p className="design-status small">
            <span>{draftLine}</span>
            <span className="muted">{s.live ? t("Live v{version} · Published {date}", { version: s.live.version, date: shortDate(s.live.publishedAt) }) : t("No published version yet")}</span>
          </p>
        </div>
        <div className="row-end design-actions">
          {mayEdit && (
            <>
              <button className="ghost" onClick={undo} disabled={!past.length} title={t("Undo")}>
                {t("Undo")}
              </button>
              <button className="ghost" onClick={redo} disabled={!future.length} title={t("Redo")}>
                {t("Redo")}
              </button>
            </>
          )}
          <div className="segmented small-seg" role="group" aria-label={t("Compare with live")}>
            <button className={compare === "draft" ? "on" : ""} aria-pressed={compare === "draft"} onClick={() => setCompare("draft")}>
              {t("Draft")}
            </button>
            <button className={compare === "live" ? "on" : ""} aria-pressed={compare === "live"} onClick={() => setCompare("live")}>
              {t("Live")}
            </button>
          </div>
          {mayEdit && s.liveDesign && s.changes.length + (dirty ? 1 : 0) > 0 && (
            <button className="link quiet" onClick={() => void resetToLive()}>
              {t("Reset draft to live")}
            </button>
          )}
        </div>
      </div>
      <Notice kind="error">{error}</Notice>
      {s.problems.length > 0 && <Notice kind="error">{s.problems.map(trLine).join(" ")}</Notice>}
      {warnings.length > 0 && (
        <Notice kind="warning">
          <ul className="problems">
            {warnings.map((w, i) => (
              <li key={i}>{tr(w)}</li>
            ))}
          </ul>
        </Notice>
      )}

      <nav className="design-tabs tabs" role="tablist" aria-label={t("Design sections")}>
        {TABS.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
            {t(label)}
            {key === "publish" && s.changes.length > 0 && <span className="tab-count">{s.changes.length}</span>}
          </button>
        ))}
      </nav>

      <div className="design-grid">
        <fieldset className="stack plain-fieldset design-editor" disabled={!mayEdit && tab !== "publish"}>
          {tab === "theme" && (
            <>
            <section className="card">
              <h2>{t("Themes")}</h2>
              <p className="muted small">
                {tx("{applyLayout} changes how the menu is arranged (dishes, sections, header, banner) and keeps your colors, fonts and logo.", { applyLayout: <strong>{t("Apply layout")}</strong> })}{" "}
                {tx("{applyTheme} also takes the theme's colors, fonts and shapes.", { applyTheme: <strong>{t("Apply full theme")}</strong> })}
              </p>
              <div className="templates">
                {library.data.templates.map((tpl) => {
                  const inUse = draft.template === tpl.key;
                  return (
                    <div key={tpl.key} className={`template${inUse ? " on" : ""}${trying === tpl.key ? " trying" : ""}`}>
                      <div className="template-mini" aria-hidden>
                        <ThemePreview draft={{ template: tpl.key, layout: tpl.layout, branding: tpl.branding }} scheme="light" lang="en" brandName={tpl.name.en} />
                      </div>
                      <strong>
                        {ln(tpl.name)}
                        {inUse && <span className="in-use small"> · {t("in use")}</span>}
                      </strong>
                      <small className="muted">{t(tpl.description)}</small>
                      <div className="template-actions">
                        <button className="ghost" aria-pressed={trying === tpl.key} onClick={() => setTrying(trying === tpl.key ? null : tpl.key)}>
                          {trying === tpl.key ? t("Stop preview") : t("Preview")}
                        </button>
                        {mayEdit && (
                          <>
                            <button onClick={() => void applyTemplate(tpl.key, false)}>{t("Apply layout")}</button>
                            <button onClick={() => void applyTemplate(tpl.key, true)}>{t("Apply full theme")}</button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
            </>
          )}
          {tab === "layout" && (
            <>
            <section className="card">
              <h2>{t("Layout")}</h2>
              {LAYOUT_CHOICES.map((c) => (
                <LayoutPick key={c.key} label={c.label} value={draft.layout[c.key]} options={c.options} onChange={(v) => setLayout({ [c.key]: v } as Partial<Layout>)} />
              ))}
              <div className="field-row">
                <span className="field-label">{t("Menu density")}</span>
                <div className="segmented small-seg" role="group" aria-label={t("Menu density")}>
                  {(
                    [
                      ["compact", "Compact"],
                      ["balanced", "Balanced"],
                      ["spacious", "Spacious"],
                    ] as const
                  ).map(([v, label]) => (
                    <button key={v} className={(draft.branding.density ?? "balanced") === v ? "on" : ""} aria-pressed={(draft.branding.density ?? "balanced") === v} onClick={() => setBranding({ density: v })}>
                      {t(label)}
                    </button>
                  ))}
                </div>
                <span className="muted small">{t("Space between dishes and sections. Compact suits long casual menus; spacious suits short premium ones.")}</span>
              </div>
              {draft.layout.header !== "wordmark" && (
                <div className="field-row">
                  <span className="field-label">{t("Logo size")}</span>
                  <input
                    type="range"
                    aria-label={t("Logo size")}
                    min={LOGO_HEIGHT.min}
                    max={LOGO_HEIGHT.max}
                    step={4}
                    value={draft.branding.logo?.height ?? LOGO_HEIGHT.default}
                    onChange={(e) => {
                      const height = Number(e.target.value);
                      const { height: _, ...rest } = draft.branding.logo ?? {};
                      setBranding({ logo: height === LOGO_HEIGHT.default ? rest : { ...rest, height } });
                    }}
                  />
                  <span className="muted small">{t("{n}px tall. Position and clear space are under Brand Assets.", { n: draft.branding.logo?.height ?? LOGO_HEIGHT.default })}</span>
                </div>
              )}
              <div className="field-row">
                <span className="field-label">{t("Branch name size")}</span>
                <input
                  type="range"
                  aria-label={t("Branch name size")}
                  min={BRANCH_NAME_SIZE.min}
                  max={BRANCH_NAME_SIZE.max}
                  step={1}
                  value={draft.branding.logo?.branchSize ?? 12}
                  onChange={(e) => setBranding({ logo: { ...draft.branding.logo, branchSize: Number(e.target.value) } })}
                />
                <label className="check">
                  <input type="checkbox" checked={!!draft.branding.logo?.branchBold} onChange={(e) => setBranding({ logo: { ...draft.branding.logo, branchBold: e.target.checked } })} />
                  {t("Bold")}
                </label>
                <span className="muted small">{t("{n}px. The branch name shows under the header.", { n: draft.branding.logo?.branchSize ?? 11.5 })}</span>
              </div>
            </section>
            {draft.layout.sections === "covers" && <SectionCoversCard brandId={brandId!} draft={draft} setBranding={setBranding} />}
            </>
          )}
          {tab === "typography" && (
            <>
            <section className="card">
              <div className="card-head">
                <h2>{t("Typography")}</h2>
                {kitFonts && (
                  <button className="ghost" disabled={kitFontsApplied} onClick={() => setBranding({ fonts: kitFonts })}>
                    {kitFontsApplied ? t("Brand fonts in use") : t("Use brand fonts")}
                  </button>
                )}
              </div>
              <p className="muted small">{t("Arabic is set on its own: pick Arabic fonts, or link them to the English ones. Check both languages with EN | AR above the preview.")}</p>
              <div className="type-block">
                <h3 className="eyebrow">{t("English")}</h3>
                <div className="grid-2">
                  {(["display", "body"] as const).map((role) => (
                    <label key={role}>
                      {role === "display" ? t("Heading font") : t("Body font")}
                      <FontSelect fonts={library.data!.fonts} brand={kit?.fonts} script="en" role={role} value={fonts[role]} onChange={(v) => setEnglishFont(role, v)} />
                    </label>
                  ))}
                </div>
                <p className="type-sample" lang="en" dir="ltr" style={{ fontFamily: fontStack(fonts.display) }}>
                  Charcoal grills · Kofta, lamb chops and grilled chicken
                </p>
              </div>
              <div className="type-block">
                <div className="card-head">
                  <h3 className="eyebrow">{t("Arabic")}</h3>
                  {englishCoversArabic && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={linkedFonts}
                      onChange={(e) =>
                        setBranding({
                          fonts: e.target.checked
                            ? { ...draft.branding.fonts, displayAr: null, bodyAr: null }
                            : { ...draft.branding.fonts, displayAr: draft.branding.fonts.display, bodyAr: draft.branding.fonts.body },
                        })
                      }
                    />
                    {t("Link English and Arabic fonts")}
                  </label>
                  )}
                </div>
                {linkedFonts ? (
                  <p className="muted small">{t("Arabic uses {heading} for headings and {body} for text.", { heading: fontName(draft.branding.fonts.display), body: fontName(draft.branding.fonts.body) })}</p>
                ) : (
                  <div className="grid-2">
                    {(["displayAr", "bodyAr"] as const).map((role) => (
                      <label key={role}>
                        {role === "displayAr" ? t("Heading font") : t("Body font")}
                        <FontSelect
                          fonts={library.data!.fonts}
                          brand={kit?.fonts}
                          script="ar"
                          role={role === "displayAr" ? "display" : "body"}
                          value={arabicFontId(fonts, role === "displayAr" ? "display" : "body")}
                          onChange={(v) => setBranding({ fonts: { ...draft.branding.fonts, [role]: v } })}
                        />
                      </label>
                    ))}
                  </div>
                )}
                <p className="type-sample" lang="ar" dir="rtl" style={{ fontFamily: fontStack(arabicFontId(fonts, "display")) }}>
                  مشويات على الفحم · كفتة، ريش ضاني وفراخ مشوية
                </p>
              </div>
              <div className="type-block">
                <h3 className="eyebrow">{t("Size and spacing")}</h3>
                <div className="grid-2">
                  <label>
                    {t("Base text size ({n}%)", { n: Math.round(draft.branding.typeScale * 100) })}
                    <input type="range" min={0.9} max={1.2} step={0.05} value={draft.branding.typeScale} onChange={(e) => setBranding({ typeScale: Number(e.target.value) })} />
                  </label>
                  <label>
                    {t("Heading scale ({n}%)", { n: Math.round((draft.branding.headingScale ?? 1) * 100) })}
                    <input type="range" min={0.85} max={1.3} step={0.05} value={draft.branding.headingScale ?? 1} onChange={(e) => setBranding({ headingScale: Number(e.target.value) })} />
                  </label>
                </div>
                <div className="field-row">
                  <span className="field-label">{t("Line height")}</span>
                  <div className="segmented small-seg" role="group" aria-label={t("Line height")}>
                    {(["tight", "normal", "relaxed"] as const).map((v) => (
                      <button key={v} className={(draft.branding.lineHeight ?? "normal") === v ? "on" : ""} aria-pressed={(draft.branding.lineHeight ?? "normal") === v} onClick={() => setBranding({ lineHeight: v })}>
                        {t(v[0]!.toUpperCase() + v.slice(1))}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>
            </>
          )}
          {tab === "colors" && (
            <>
            <section className="card">
              <div className="card-head">
                <h2>{t("Colors")}</h2>
                <div className="segmented small-seg" role="group" aria-label={t("Color editing")}>
                  <button className={colorMode === "simple" ? "on" : ""} aria-pressed={colorMode === "simple"} onClick={() => toSimple()}>
                    {t("Simple")}
                  </button>
                  <button className={colorMode === "advanced" ? "on" : ""} aria-pressed={colorMode === "advanced"} onClick={() => setColorMode("advanced")}>
                    {t("Advanced")}
                  </button>
                </div>
              </div>

              <div className="field-row">
                <span className="field-label">{t("Guest appearance")}</span>
                <div className="segmented small-seg" role="group" aria-label={t("Guest appearance")}>
                  {(
                    [
                      ["auto", "Follow device"],
                      ["light", "Always light"],
                      ["dark", "Always dark"],
                    ] as const
                  ).map(([v, label]) => (
                    <button
                      key={v}
                      className={draft.branding.colorScheme === v ? "on" : ""}
                      aria-pressed={draft.branding.colorScheme === v}
                      onClick={() => setBranding({ colorScheme: v, dark: v === "light" ? draft.branding.dark : (draft.branding.dark ?? (draft.branding.simple ? derivePalettes(draft.branding.simple).dark : structuredClone(draft.branding.light))) })}
                    >
                      {t(label)}
                    </button>
                  ))}
                </div>
              </div>

              {colorMode === "simple" ? (
                <div className="stack">
                  <div className="field-row">
                    <span className="field-label">{t("Brand accent")}</span>
                    <ColorField label={t("Brand accent")} value={simple.accent} swatches={swatches} onChange={(v) => setSimple({ ...simple, accent: v })} />
                    <span className="muted small">{t("Used for prices on offer, the Order button and selected states, the same in light and dark.")}</span>
                  </div>
                  <div className="field-row">
                    <span className="field-label">{t("Background character")}</span>
                    <div className="segmented small-seg" role="group" aria-label={t("Background character")}>
                      {(["warm", "neutral", "cool"] as const).map((v) => (
                        <button key={v} className={simple.character === v ? "on" : ""} aria-pressed={simple.character === v} onClick={() => setSimple({ ...simple, character: v })}>
                          {t(v[0]!.toUpperCase() + v.slice(1))}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="field-row">
                    <span className="field-label">{t("Contrast")}</span>
                    <div className="segmented small-seg" role="group" aria-label={t("Contrast")}>
                      {(["soft", "standard", "strong"] as const).map((v) => (
                        <button key={v} className={simple.contrast === v ? "on" : ""} aria-pressed={simple.contrast === v} onClick={() => setSimple({ ...simple, contrast: v })}>
                          {t(v[0]!.toUpperCase() + v.slice(1))}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="swatch-row" aria-hidden>
                    {(["light", "dark"] as const).map((m) => {
                      const pal = draft.branding[m] ?? draft.branding.light;
                      return (
                        <span key={m} className="swatch-set" title={m === "light" ? t("Light colors") : t("Dark colors")}>
                          {[pal.bg, pal.surface, pal.line, pal.muted, pal.ink, pal.accent].map((c, i) => (
                            <span key={i} style={{ background: c }} />
                          ))}
                        </span>
                      );
                    })}
                  </div>
                  {!draft.branding.simple && <p className="muted small">{t("Your colors were set one by one. Changing any choice here replaces them with derived colors (you can undo).")}</p>}
                </div>
              ) : (
                <>
                  <p className="muted small">{t("Each color has a light and a dark version side by side. Opening a dark color switches the preview to dark.")}</p>
                  <div className="color-table" role="table" aria-label={t("Colors")}>
                    <div className="color-row head" role="row">
                      <span role="columnheader" />
                      <span role="columnheader">{t("Light")}</span>
                      <span role="columnheader">{t("Dark")}</span>
                    </div>
                    {PALETTE_KEYS.map((k, i) => (
                      <div key={k} className="color-row" role="row">
                        <span role="rowheader">{t(COLOR_LABELS[k])}</span>
                        <span role="cell">
                          <ColorField label={`${t(COLOR_LABELS[k])} (${t("light")})`} value={draft.branding.light[k]} swatches={swatches} onOpen={() => setPreviewScheme("light")} onChange={(v) => setColor("light", k, v)} />
                        </span>
                        <span role="cell">
                          {draft.branding.dark ? (
                            <ColorField label={`${t(COLOR_LABELS[k])} (${t("dark")})`} value={draft.branding.dark[k]} swatches={swatches} onOpen={() => setPreviewScheme("dark")} onChange={(v) => setColor("dark", k, v)} />
                          ) : (
                            i === 0 && (
                              <button className="small-button" onClick={() => setBranding({ dark: structuredClone(draft.branding.light), simple: null })}>
                                {t("Add dark colors")}
                              </button>
                            )
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                  {!draft.branding.dark && <p className="muted small">{t("No dark colors, so the menu always shows light.")}</p>}
                  {draft.branding.dark && draft.branding.colorScheme === "light" && (
                    <div>
                      <button className="ghost" onClick={() => setBranding({ dark: null, simple: null })}>
                        {t("Remove dark colors")}
                      </button>
                    </div>
                  )}
                </>
              )}

              <Accessibility branding={draft.branding} />
            </section>
            </>
          )}
          {tab === "components" && (
            <>
            <section className="card">
              <h2>{t("Dishes")}</h2>
              <p className="muted small">{t("Curated looks for photos, the section bar, prices and sold-out dishes. Each one is checked in the preview.")}</p>
              {draft.layout.card === "list" && (
                <Choice label="Photos" value={comp.photo ?? "thumb"} onChange={(v) => setComponents({ photo: v })} options={[["thumb", "Small, beside the text"], ["large", "Large, above the text"]]} />
              )}
              {draft.layout.card !== "compact" && (
                <>
                  <Choice label="Photo shape" value={comp.ratio ?? "auto"} onChange={(v) => setComponents({ ratio: v === "auto" ? undefined : v })} options={[["auto", "Layout default"], ["square", "Square"], ["4:3", "4:3"], ["wide", "Wide"]]} />
                  <Choice label="Photo fit" value={comp.fit ?? "cover"} onChange={(v) => setComponents({ fit: v })} options={[["cover", "Fill the shape"], ["contain", "Whole photo"]]} hint="Photos you framed on the dish page always show whole." />
                  <Choice label="Dishes without a photo" value={comp.placeholder ?? "glyph"} onChange={(v) => setComponents({ placeholder: v })} options={[["glyph", "Section icon"], ["plain", "Plain tile"]]} />
                </>
              )}
              <Choice label="Price" value={comp.price ?? "below"} onChange={(v) => setComponents({ price: v })} options={[["below", "Under the name"], ["beside", "Beside the name"]]} />
              <Choice
                label="Sold out"
                value={comp.soldOut ?? "muted"}
                onChange={(v) => setComponents({ soldOut: v })}
                options={[["muted", "Muted"], ["label", "Label only"], ["overlay", "Over the photo"], ["crossed", "Price crossed out"]]}
                hint="Every style keeps the “Sold out” label, so it never relies on colour alone."
              />
            </section>
            <section className="card">
              <h2>{t("Section bar")}</h2>
              <Choice label="Style" value={comp.nav ?? "chips"} onChange={(v) => setComponents({ nav: v })} options={[["chips", "Chips"], ["tabs", "Tabs with an underline"]]} />
              <Choice label="While scrolling" value={comp.sticky === false ? "scroll" : "stick"} onChange={(v) => setComponents({ sticky: v === "stick" ? undefined : false })} options={[["stick", "Stays at the top"], ["scroll", "Scrolls away"]]} hint="The search box moves with the section bar." />
            </section>
            <section className="card">
              <h2>{t("Shape & depth")}</h2>
              <p className="muted small">{t("Keep these restrained: small corners and soft or no shadows read best on a phone.")}</p>
              <div className="narrow-form">
                <label>
                  {t("Corner roundness ({n}px)", { n: draft.branding.radius })}
                  <input type="range" min={0} max={28} step={1} value={draft.branding.radius} onChange={(e) => setBranding({ radius: Number(e.target.value) })} />
                </label>
              </div>
              <Choice label="Buttons" value={draft.branding.buttonShape} onChange={(v) => setBranding({ buttonShape: v })} options={[["pill", "Pill"], ["rounded", "Rounded"], ["square", "Square"]]} />
              <Choice label="Shadows" value={draft.branding.shadow} onChange={(v) => setBranding({ shadow: v })} options={[["none", "None"], ["soft", "Soft"], ["deep", "Deep"]]} />
            </section>
            <SurfaceCard brandId={brandId!} draft={draft} setBranding={setBranding} />
            </>
          )}
          {tab === "assets" && (
            <>
            <BrandAssets brandId={brandId!} draft={draft} setBranding={setBranding} edit={edit} busy={busy} run={run} />
            <ContactLinksCard draft={draft} setBranding={setBranding} />
            <MenuFooterCard draft={draft} setBranding={setBranding} />
            <MediaLibraryCard brandId={brandId!} />
            </>
          )}
          {tab === "features" && <GuestFeaturesCard draft={draft} setBranding={setBranding} openComponents={() => setTab("components")} />}
          {tab === "publish" && (
            <>
              <Release brandId={brandId!} state={s} dirty={dirty} onDone={() => void state.reload()} onScheduled={() => setScheduledKey((k) => k + 1)} />
              <DesignSchedules brandId={brandId!} reloadKey={`${scheduledKey}:${s.live?.version}`} branches={s.branches} />
              <DesignHistory
                brandId={brandId!}
                liveVersion={s.live?.version ?? null}
                reloadKey={s.live?.version}
                peeking={peek?.version ?? null}
                onPreview={(v) => {
                  setTrying(null);
                  setCompare("draft");
                  setPeek(v);
                }}
                onRestore={(v) => {
                  setPeek(null);
                  edit(structuredClone(v.design));
                }}
                mayEdit={mayEdit}
              />
            </>
          )}
        </fieldset>

        <section className="preview design-preview">
          <PreviewToolbar
            device={device}
            setDevice={setDevice}
            scheme={previewScheme}
            setScheme={setPreviewScheme}
            hasDark={!!draft.branding.dark}
            lang={lang}
            setLang={setLang}
          />
          {tried && compare === "draft" && (
            <p className="small preview-note">
              {t("Previewing {name}. Nothing is applied.", { name: ln(tried.name) })}{" "}
              <button className="link" onClick={() => setTrying(null)}>
                {t("Stop preview")}
              </button>
            </p>
          )}
          {peek && !tried && compare === "draft" && (
            <p className="small preview-note">
              {t("Previewing published design v{version}. Nothing is applied.", { version: peek.version })}{" "}
              <button className="link" onClick={() => setPeek(null)}>
                {t("Stop preview")}
              </button>
            </p>
          )}
          {compare === "live" && <p className="small preview-note">{t("Showing the live design guests see now. Switch to Draft to see your changes.")}</p>}
          <MenuPreview
            branchId={shownBranch}
            draft={shownDraft}
            live={compare === "live"}
            scheme={previewScheme}
            lang={lang}
            device={device}
            fallback={<ThemePreview draft={compare === "live" && s.liveDesign ? s.liveDesign : shownDraft} scheme={previewScheme} lang={lang} brandName={lang === "ar" ? (brand?.nameAr ?? "") : (brand?.nameEn ?? "")} />}
          />
          <p className="muted small">{t("Updates as you edit, before saving. Scroll inside the preview to see the whole menu.")}</p>
        </section>
      </div>
    </>
  );
}

const COMPONENT_DEFAULTS: Components = { photo: "thumb", fit: "cover", placeholder: "glyph", nav: "chips", sticky: true, price: "below", soldOut: "muted" };

/** A labelled row of segmented choices. */
function Choice<V extends string>({ label, value, options, onChange, hint }: { label: string; value: V | string; options: readonly (readonly [V, string])[]; onChange: (v: V) => void; hint?: string }) {
  return (
    <div className="field-row">
      <span className="field-label">{t(label)}</span>
      <div className="segmented small-seg" role="group" aria-label={t(label)}>
        {options.map(([v, text]) => (
          <button key={v} className={value === v ? "on" : ""} aria-pressed={value === v} onClick={() => onChange(v)}>
            {t(text)}
          </button>
        ))}
      </div>
      {hint && <span className="muted small">{t(hint)}</span>}
    </div>
  );
}

function PreviewToolbar(props: {
  device: Device;
  setDevice: (d: Device) => void;
  scheme: "light" | "dark";
  setScheme: (s: "light" | "dark") => void;
  hasDark: boolean;
  lang: "ar" | "en";
  setLang: (l: "ar" | "en") => void;
}) {
  return (
    <div className="preview-toolbar" role="toolbar" aria-label={t("Preview")}>
      <div className="segmented small-seg" role="group" aria-label={t("Device")}>
        {(Object.keys(DEVICES) as Device[]).map((d) => (
          <button key={d} className={props.device === d ? "on" : ""} aria-pressed={props.device === d} onClick={() => props.setDevice(d)}>
            {t(DEVICES[d].label)}
          </button>
        ))}
      </div>
      <div className="segmented small-seg" role="group" aria-label={t("Light or dark")}>
        <button className={props.scheme === "light" ? "on" : ""} aria-pressed={props.scheme === "light"} onClick={() => props.setScheme("light")}>
          {t("Light")}
        </button>
        <button
          className={props.scheme === "dark" ? "on" : ""}
          aria-pressed={props.scheme === "dark"}
          disabled={!props.hasDark}
          title={props.hasDark ? undefined : t("This design has no dark colors yet (Colors tab)")}
          onClick={() => props.setScheme("dark")}
        >
          {t("Dark")}
        </button>
      </div>
      <div className="segmented small-seg" role="group" aria-label={t("Preview language")}>
        <button className={props.lang === "en" ? "on" : ""} aria-pressed={props.lang === "en"} onClick={() => props.setLang("en")}>
          EN
        </button>
        <button className={props.lang === "ar" ? "on" : ""} aria-pressed={props.lang === "ar"} onClick={() => props.setLang("ar")} lang="ar">
          AR
        </button>
      </div>
    </div>
  );
}

/**
 * The real guest page of one of the brand's branches, drawn with the unsaved design, so the preview
 * shows the brand's own dishes, banners and logo exactly as guests will. It scrolls like the guest
 * page does. Tablet and desktop are drawn at their real width and scaled down to fit. Falls back
 * to the sample phone when no branch can be loaded.
 */
function MenuPreview({ branchId, draft, live, scheme, lang, device, fallback }: { branchId: string | undefined; draft: DesignDraft; live: boolean; scheme: "light" | "dark"; lang: "ar" | "en"; device: Device; fallback: ReactNode }) {
  const menu = useLoad(() => (branchId ? get<DraftPreview>(`/branches/${branchId}/preview`) : Promise.resolve(null)), [branchId]);
  const page = usePreviewPage();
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
    // The iframe follows the dashboard's own light or dark setting, so pin the scheme shown.
    // Live: the design the branch shows guests now, as it comes with the branch's menu.
    const look = live && m.brand.design ? m.brand.design : shown;
    const branding = { ...look.branding, colorScheme: scheme === "dark" && look.branding.dark ? ("dark" as const) : ("light" as const) };
    const snap = { ...m, brand: { ...m.brand, design: { ...base, template: look.template, layout: look.layout, branding } } };
    return page(snap, lang, m.view ? new Date(m.view.at) : new Date());
  }, [menu.data, shown, live, scheme, lang, page]);
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 400, h: 720 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setRoom({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!branchId || menu.error) return <>{fallback}</>;
  const width = DEVICES[device].width;
  // The phone frame adds 20px; never draw the page larger than life.
  const scale = Math.min(1, (room.w - (device === "mobile" ? 20 : 0)) / width);
  const frameHeight = Math.max(320, room.h - (device === "mobile" ? 20 : 0)) / scale;
  return (
    <div className="preview-stage" ref={box}>
      {/* Left to right even in the Arabic dashboard: the scaled page is pinned to its top-left corner. */}
      <div className={device === "mobile" ? "phone" : "screen"} dir="ltr" style={{ width: width * scale + (device === "mobile" ? 20 : 2), height: device === "mobile" ? undefined : frameHeight * scale + 2 }}>
        {html ? (
          <iframe
            title={t("Design preview")}
            srcDoc={html}
            sandbox="allow-scripts"
            style={{ width, height: device === "mobile" ? `${100 / scale}%` : frameHeight, transform: scale < 1 ? `scale(${scale})` : undefined, transformOrigin: "0 0" }}
          />
        ) : (
          <Loading />
        )}
      </div>
    </div>
  );
}

/** English fonts for English text and Arabic fonts for Arabic text; a font picked before stays listed. */
function FontSelect({ fonts, brand, script, role, value, onChange }: { fonts: DesignLibrary["fonts"]; brand?: KitFonts; script: "en" | "ar"; role: "display" | "body"; value: string; onChange: (id: string) => void }) {
  const fits = (f: DesignLibrary["fonts"][number]) => (script === "en" ? f.latin : f.arabic) && (f.role === "both" || f.role === role);
  // The brand kit's fonts for this script come first, in any role (a kit's text font may head a menu).
  const brandIds = new Set(brand ? (script === "en" ? [brand.display, brand.body] : [brand.displayAr, brand.bodyAr]).filter((id): id is string => !!id) : []);
  const brandFonts = fonts.filter((f) => brandIds.has(f.id));
  const shown = fonts.filter((f) => fits(f) && !brandIds.has(f.id));
  const current = fonts.find((f) => f.id === value && !fits(f) && !brandIds.has(f.id));
  const serif = (f: DesignLibrary["fonts"][number]) => /serif/.test(f.stack) && !/sans-serif/.test(f.stack);
  const group = (label: string, list: DesignLibrary["fonts"]) =>
    list.length > 0 && (
      <optgroup label={t(label)}>
        {list.map((f) => (
          <option key={f.id} value={f.id}>
            {f.family}
          </option>
        ))}
      </optgroup>
    );
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      {current && group("In use now", [current])}
      {group("Brand fonts", brandFonts)}
      {/* The in-page Select reads <option>/<optgroup> children directly, so no fragment here. */}
      {script === "en" && group("Serif", shown.filter(serif))}
      {script === "en" && group("Sans serif", shown.filter((f) => !serif(f)))}
      {script === "ar" && (
        shown.map((f) => (
          <option key={f.id} value={f.id}>
            {f.family}
          </option>
        ))
      )}
    </Select>
  );
}

/** Readability of the colors guests read, in light and dark: a quiet summary that opens to details. */
function Accessibility({ branding }: { branding: Branding }) {
  const [open, setOpen] = useState(false);
  const sets = (["light", "dark"] as const).flatMap((m) => {
    const pal = m === "dark" ? branding.dark : branding.light;
    return pal && (m === "light" ? branding.colorScheme !== "dark" : branding.colorScheme !== "light") ? [{ mode: m, checks: contrastChecks(pal) }] : [];
  });
  const all = sets.flatMap((x) => x.checks);
  const passed = all.filter((c) => c.level === "pass").length;
  const warned = all.filter((c) => c.level === "warn").length;
  const failed = all.filter((c) => c.level === "fail").length;
  return (
    <div className="a11y">
      <button className="link quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("Accessibility: ✓ {n} passed", { n: passed })}{warned ? ` · ⚠ ${tn(warned, "{n} warning", "{n} warnings")}` : ""}
        {failed ? ` · ✕ ${t("{n} too low", { n: failed })}` : ""}
      </button>
      {open && (
        <table className="a11y-table small">
          <tbody>
            {sets.flatMap(({ mode, checks }) =>
              checks.map((c) => (
                <tr key={mode + c.label} className={c.level}>
                  <td>{c.level === "pass" ? "✓" : c.level === "warn" ? "⚠" : "✕"}</td>
                  <td>
                    {t(c.label)} <span className="muted">({mode === "light" ? t("light") : t("dark")})</span>
                  </td>
                  <td className="num">
                    {c.ratio}:1 <span className="muted">{t("aim {target}", { target: c.target })}</span>
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      )}
    </div>
  );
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
      <div className={`theme theme-${L.card} sections-${L.sections}`} style={tokens as CSSProperties} dir={lang === "ar" ? "rtl" : "ltr"} lang={lang}>
        <header className="t-head">
          {L.header !== "wordmark" && draft.branding.logoUrl && <img src={logoSrc(scheme === "dark" && draft.branding.dark && draft.branding.logo?.darkUrl ? draft.branding.logo.darkUrl : draft.branding.logoUrl)} alt="" />}
          {(L.header !== "logo" || !draft.branding.logoUrl) && <strong className="t-display">{name}</strong>}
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

/** An uploaded logo lives on the guest site; the dashboard reads the same file through the API. */
const logoSrc = (url: string) => (url.startsWith("/media/") ? `/api${url}` : url);

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "short" });
const shortDateTime = (iso: string) => new Date(iso).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Where a branch stands against the brand's design: up to date with the saved draft, behind the
 * latest published version, or on the latest version with draft (or banner) changes still to send.
 */
function branchStatus(b: DesignState["branches"][number], latest: number | null): { label: string; tone: "ok" | "warn" | ""; hint?: string } {
  if (!b.published) return { label: "Menu not published yet", tone: "" };
  if (b.upToDate) return { label: "Up to date", tone: "ok" };
  if (latest && b.liveVersion !== latest) return { label: "Update available", tone: "warn", hint: t("Latest v{version}", { version: latest }) };
  return { label: "New changes to publish", tone: "warn" };
}

/** Publish the saved design to branches: a new design version, without the rest of their drafts. */
function Release({ brandId, state, dirty, onDone, onScheduled }: { brandId: string; state: DesignState; dirty: boolean; onDone: () => void; onScheduled: () => void }) {
  const ask = useConfirm();
  const { can } = useSession();
  const { branches } = useOrg();
  const outdated = state.branches.filter((b) => b.published && !b.upToDate).map((b) => b.branchId);
  const [chosen, setChosen] = useState<string[]>(outdated);
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const nameOf = (b: DesignState["branches"][number]) => ln(b.name) || nm(branches.find((x) => x.id === b.branchId)) || "";
  const next = state.changes.length || !state.live ? (state.live?.version ?? 0) + 1 : state.live.version;
  const latest = state.live?.version ?? null;
  // "Publish now", or "Schedule": a start and optional end, picked in Cairo time like branch releases.
  const [when, setWhen] = useState<"now" | "schedule">("now");
  const [name, setName] = useState("");
  const [startLocal, setStartLocal] = useState("");
  const [endLocal, setEndLocal] = useState("");
  const summary = (extra: ReactNode) => {
    const picked = state.branches.filter((b) => chosen.includes(b.branchId)).map(nameOf);
    return (
        <div className="release-confirm">
          <p>
            <span className="muted">{t("Publish to")}</span> {picked.join(t(", "))}
          </p>
          {state.changes.length > 0 && (
            <ul className="small">
              {state.changes.slice(0, 5).map((c, i) => (
                <li key={i}>{trLine(c)}</li>
              ))}
              {state.changes.length > 5 && <li className="muted">{tn(state.changes.length - 5, "and {n} more change", "and {n} more changes")}</li>}
            </ul>
          )}
          {extra}
          <p>{t("No menu items, prices or availability changes will be published.")}</p>
        </div>
    );
  };
  const release = async () => {
    const ok = await ask({ title: t("Publish design v{version}?", { version: next }), body: summary(null), confirmLabel: t("Publish design") });
    if (!ok) return;
    const r = await run(() => api<{ version: number | null; results: { branchId: string; status: string }[] }>("POST", `/brands/${brandId}/design/release`, { branchIds: chosen }));
    if (r) {
      const n = r.results.filter((x) => x.status === "published").length;
      const never = r.results.filter((x) => x.status === "never_published").length;
      const head = r.version ? tn(n, "Design v{version} published to {n} branch.", "Design v{version} published to {n} branches.", { version: r.version }) : tn(n, "Design published to {n} branch.", "Design published to {n} branches.");
      setDone(never ? `${head} ${tn(never, "{n} not yet published, so they'll get it at their first publish.", "{n} not yet published, so they'll get it at their first publish.")}` : head);
      onDone();
    }
  };
  const schedule = async () => {
    if (!startLocal) return;
    const startAt = zonedToUtc(startLocal, SCHEDULE_TZ);
    const endAt = endLocal ? zonedToUtc(endLocal, SCHEDULE_TZ) : null;
    const ok = await ask({
      title: t("Schedule the design for {time}?", { time: cairoTime(startAt.toISOString()) }),
      body: summary(
        <p>
          {endAt
            ? t("On {time} each branch goes back to the design it had before. A branch that gets another design in between keeps it.", { time: cairoTime(endAt.toISOString()) })
            : t("It stays until another design is published.")}
        </p>,
      ),
      confirmLabel: t("Schedule design"),
    });
    if (!ok) return;
    const r = await run(() => api("POST", `/brands/${brandId}/design/schedules`, { name, startAt: startAt.toISOString(), endAt: endAt?.toISOString() ?? null, branchIds: chosen }));
    if (r) {
      setDone(t("Scheduled for {time} (Cairo time). The design is locked as it is now; later edits stay in the draft.", { time: cairoTime(startAt.toISOString()) }));
      setName("");
      setStartLocal("");
      setEndLocal("");
      onScheduled();
    }
  };
  if (!can("publish"))
    return (
      <section className="card release">
        <h2>{t("Publish design")}</h2>
        <p className="muted">{t("Publishing the design needs a brand manager or an Owner. Your saved draft is ready for them.")}</p>
      </section>
    );
  return (
    <section className="card release">
      <h2>{t("Publish design")}</h2>
      <p className="small release-version">
        {t("Version")} <strong>v{next}</strong>{" "}
        <span className="muted">{next === state.live?.version ? t("(live now, nothing new to publish)") : state.live ? t("(live now: v{version})", { version: state.live.version }) : t("(the first published design)")}</span>
      </p>
      {state.changes.length > 0 && (
        <div className="release-changes">
          <p className="small">
            <strong>
              {tn(state.changes.length, "{n} design change", "{n} design changes")}
            </strong>{" "}
            <span className="muted">{state.live ? t("since v{version}", { version: state.live.version }) : t("since the live menus")}</span>
          </p>
          <ul className="problems small">
            {state.changes.map((c, i) => (
              <li key={i}>{trLine(c)}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="quick-pick small">
        <button className="link quiet" onClick={() => setChosen(state.branches.map((b) => b.branchId))}>
          {t("Select all")}
        </button>
        <button className="link quiet" onClick={() => setChosen(outdated)}>
          {t("Select outdated")}
        </button>
        <button className="link quiet" onClick={() => setChosen([])}>
          {t("Clear")}
        </button>
      </div>
      <div className="table-scroll">
        <table className="table release-branches">
          <thead>
            <tr>
              <th>{t("Branch")}</th>
              <th>{t("Live")}</th>
              <th>{t("Last published")}</th>
              <th>{t("Status")}</th>
            </tr>
          </thead>
          <tbody>
            {state.branches.map((b) => {
              const status = branchStatus(b, latest);
              return (
                <tr key={b.branchId} className={chosen.includes(b.branchId) ? "on" : ""}>
                  <td>
                    <label className="check">
                      <input type="checkbox" checked={chosen.includes(b.branchId)} onChange={() => setChosen((c) => (c.includes(b.branchId) ? c.filter((x) => x !== b.branchId) : [...c, b.branchId]))} />
                      <span>{nameOf(b)}</span>
                    </label>
                  </td>
                  <td>{!b.published ? <span className="muted">—</span> : b.liveVersion ? `v${b.liveVersion}` : <span className="muted">{t("Earlier design")}</span>}</td>
                  <td className="muted">{b.livePublishedAt ? shortDateTime(b.livePublishedAt) : "—"}</td>
                  <td>
                    <span className={`state ${status.tone}`}>{t(status.label)}</span>
                    {status.hint && <span className="muted small block">{status.hint}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted small">{t("No menu items, prices or availability changes will be published. Banners go out with the design.")}</p>
      <Choice
        label="When"
        value={when}
        options={[
          ["now", t("Publish now")],
          ["schedule", t("Schedule")],
        ]}
        onChange={setWhen}
      />
      {when === "schedule" && (
        <div className="release-schedule">
          <label>
            {t("Name (optional)")}
            <input value={name} maxLength={80} placeholder={t("Ramadan theme")} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="grid-2">
            <label>
              {t("Goes live at (Cairo time)")}
              <input type="datetime-local" value={startLocal} min={cairoInputNow()} onChange={(e) => setStartLocal(e.target.value)} />
            </label>
            <label>
              {t("Ends at (optional)")}
              <input type="datetime-local" value={endLocal} min={startLocal || cairoInputNow()} onChange={(e) => setEndLocal(e.target.value)} />
            </label>
          </div>
          <p className="muted small">{endLocal ? t("At the end, each branch goes back to the design it had before.") : t("Without an end, it stays until another design is published.")}</p>
        </div>
      )}
      {dirty && <Notice kind="warning">{t("Save the draft first. Only the saved draft is published.")}</Notice>}
      <Notice kind="success">{done}</Notice>
      <Notice kind="error">{error}</Notice>
      <div className="row-end">
        <Link to={`/brands/${brandId}/banners`}>{t("Banners")}</Link>
        <span className="muted small">{tn(chosen.length, "{n} of {total} branch selected", "{n} of {total} branches selected", { total: state.branches.length })}</span>
        {when === "now" ? (
          <button className="primary" disabled={busy || dirty || !chosen.length || !state.saved} onClick={() => void release()}>
            {busy ? t("Publishing…") : t("Publish design")}
          </button>
        ) : (
          <button className="primary" disabled={busy || dirty || !chosen.length || !state.saved || !startLocal} onClick={() => void schedule()}>
            {busy ? t("Scheduling…") : t("Schedule design")}
          </button>
        )}
      </div>
    </section>
  );
}
