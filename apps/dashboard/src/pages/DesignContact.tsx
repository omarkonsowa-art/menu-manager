import { useState } from "react";
import { normalizeSocial, SOCIAL_KEYS, type ContactLinks, type Localized, type MenuFooter, type SocialKey } from "@menu/core";
import type { Branding, DesignDraft } from "../api";
import { t } from "../i18n";

const NAMES: Record<SocialKey, string> = { instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", whatsapp: "WhatsApp", phone: "Phone|contact", website: "Website" };
const PLACEHOLDERS: Record<SocialKey, string> = {
  instagram: "@seekhmashwy",
  facebook: "seekhmashwy",
  tiktok: "@seekhmashwy",
  whatsapp: "010 1234 5678",
  phone: "19019",
  website: "seekhmashwy.com",
};
const HINTS: Record<SocialKey, string> = {
  instagram: "The handle or the page link.",
  facebook: "The page name or the page link.",
  tiktok: "The handle or the page link.",
  whatsapp: "The number guests chat with. The link is made for you.",
  phone: "A number or hotline. Guests tap it to call.",
  website: "The address, with or without https.",
};

/**
 * Contact and social links (Brand Assets tab): one row per link with its value, whether guests see
 * it, an optional label and its place in the order (drag the row, or use the arrows). What staff
 * type is turned into a working link as they type; a branch's own phone and WhatsApp still win.
 */
export function ContactLinksCard({ draft, setBranding }: { draft: DesignDraft; setBranding: (b: Partial<Branding>) => void }) {
  const b = draft.branding;
  const links: ContactLinks = b.links ?? {};
  const order = [...(links.order ?? []), ...SOCIAL_KEYS.filter((k) => !links.order?.includes(k))];
  const [typing, setTyping] = useState<Partial<Record<SocialKey, string>>>({});
  const [dragged, setDragged] = useState<SocialKey | null>(null);
  // Store only what differs from the default look; nothing at all when nothing does.
  const setLinks = (patch: Partial<ContactLinks>) => {
    const next: ContactLinks = { ...links, ...patch };
    if (next.order && next.order.every((k, i) => k === SOCIAL_KEYS[i])) delete next.order;
    if (!next.hidden?.length) delete next.hidden;
    if (next.style !== "icons") delete next.style;
    if (next.labels) {
      const labels = Object.fromEntries(Object.entries(next.labels).filter(([, l]) => l && (l.en?.trim() || l.ar?.trim())));
      if (Object.keys(labels).length) next.labels = labels;
      else delete next.labels;
    }
    setBranding({ links: Object.keys(next).length ? next : null });
  };
  const move = (k: SocialKey, to: number) => {
    const rest = order.filter((x) => x !== k);
    rest.splice(Math.max(0, Math.min(rest.length, to)), 0, k);
    setLinks({ order: rest });
  };
  const setLabel = (k: SocialKey, lang: keyof Localized, text: string) => setLinks({ labels: { ...links.labels, [k]: { ...links.labels?.[k], [lang]: text } } });

  return (
    <section className="card">
      <h2>{t("Contact and social links")}</h2>
      <p className="muted small">{t("Shown at the end of every branch menu, in this order. Drag a row or use the arrows to reorder. A branch's own phone and WhatsApp replace the brand's.")}</p>
      <div className="field-row">
        <span className="field-label">{t("Show as")}</span>
        <div className="segmented small-seg" role="group" aria-label={t("Show as")}>
          {(
            [
              ["text", t("Icons with text")],
              ["icons", t("Icons only")],
            ] as const
          ).map(([v, label]) => (
            <button key={v} className={(links.style ?? "text") === v ? "on" : ""} aria-pressed={(links.style ?? "text") === v} onClick={() => setLinks({ style: v })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <ol className="contact-links">
        {order.map((k, i) => {
          const value = b.social[k] ?? "";
          const shown = !links.hidden?.includes(k);
          const raw = typing[k];
          return (
            <li
              key={k}
              className={`contact-link${dragged === k ? " dragging" : ""}`}
              draggable
              onDragStart={(e) => {
                setDragged(k);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDragged(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragged && dragged !== k) move(dragged, i);
                setDragged(null);
              }}
            >
              <span className="drag-handle" aria-hidden="true">
                ⋮⋮
              </span>
              <div className="contact-main">
                <label>
                  {t(NAMES[k])}
                  <input
                    value={raw ?? value}
                    placeholder={PLACEHOLDERS[k]}
                    dir="ltr"
                    onFocus={() => setTyping({ ...typing, [k]: value })}
                    onBlur={() => setTyping({ ...typing, [k]: undefined })}
                    onChange={(e) => {
                      setTyping({ ...typing, [k]: e.target.value });
                      setBranding({ social: { ...b.social, [k]: normalizeSocial(k, e.target.value) } });
                    }}
                  />
                </label>
                <span className="muted small">{raw !== undefined && value && raw.trim() !== value ? t("Saved as {value}", { value }) : t(HINTS[k])}</span>
                {value && (
                  <div className="grid-2 contact-labels">
                    <input value={links.labels?.[k]?.en ?? ""} maxLength={40} placeholder={t("Label in English (optional)")} aria-label={t("Label in English (optional)")} onChange={(e) => setLabel(k, "en", e.target.value)} />
                    <input value={links.labels?.[k]?.ar ?? ""} maxLength={40} dir="rtl" lang="ar" placeholder={t("Label in Arabic (optional)")} aria-label={t("Label in Arabic (optional)")} onChange={(e) => setLabel(k, "ar", e.target.value)} />
                  </div>
                )}
              </div>
              <label className="check contact-shown">
                <input type="checkbox" checked={shown} disabled={!value} onChange={(e) => setLinks({ hidden: e.target.checked ? links.hidden?.filter((x) => x !== k) : [...(links.hidden ?? []), k] })} />
                <span>{t("Visible")}</span>
              </label>
              <span className="contact-move">
                <button className="ghost" disabled={i === 0} aria-label={t("Move up")} onClick={() => move(k, i - 1)}>
                  ↑
                </button>
                <button className="ghost" disabled={i === order.length - 1} aria-label={t("Move down")} onClick={() => move(k, i + 1)}>
                  ↓
                </button>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const FOOTER_LINES: { key: keyof MenuFooter | "note"; label: string; en: string; ar: string }[] = [
  { key: "tax", label: "Tax and pricing", en: "Prices include 14% VAT.", ar: "الأسعار شاملة ضريبة القيمة المضافة 14٪." },
  { key: "service", label: "Service charge", en: "A 12% service charge applies at selected branches.", ar: "تُضاف خدمة 12٪ في بعض الفروع." },
  { key: "allergens", label: "Allergens", en: "Please tell your waiter about any allergies.", ar: "من فضلك أخبر الويتر بأي حساسية من الطعام." },
  { key: "note", label: "Custom message", en: "Thank you for dining with us.", ar: "شكرًا لزيارتكم." },
];

/** Menu Footer: up to four short lines at the end of every branch menu, each in English and Arabic. */
export function MenuFooterCard({ draft, setBranding }: { draft: DesignDraft; setBranding: (b: Partial<Branding>) => void }) {
  const b = draft.branding;
  const lineOf = (k: keyof MenuFooter | "note") => (k === "note" ? b.note : b.footer?.[k]);
  const setLine = (k: keyof MenuFooter | "note", lang: keyof Localized, text: string) => {
    const cur = lineOf(k);
    const line = { en: cur?.en ?? "", ar: cur?.ar ?? "", [lang]: text };
    const value = line.en.trim() || line.ar.trim() ? line : undefined;
    if (k === "note") return setBranding({ note: value });
    const footer: MenuFooter = { ...b.footer, [k]: value };
    for (const key of Object.keys(footer) as (keyof MenuFooter)[]) if (!footer[key]) delete footer[key];
    setBranding({ footer: Object.keys(footer).length ? footer : null });
  };
  return (
    <section className="card">
      <h2>{t("Menu footer")}</h2>
      <p className="muted small">{t("Short lines at the end of every branch menu. Fill only the ones you need; empty lines don't show.")}</p>
      {FOOTER_LINES.map((f) => (
        <div key={f.key} className="footer-line">
          <span className="field-label">{t(f.label)}</span>
          <div className="grid-2">
            {(["en", "ar"] as const).map((l) => (
              <input
                key={l}
                dir={l === "ar" ? "rtl" : "ltr"}
                lang={l}
                maxLength={300}
                aria-label={`${t(f.label)} · ${l === "en" ? t("English") : t("Arabic")}`}
                value={lineOf(f.key)?.[l] ?? ""}
                placeholder={l === "en" ? f.en : f.ar}
                onChange={(e) => setLine(f.key, l, e.target.value)}
              />
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
