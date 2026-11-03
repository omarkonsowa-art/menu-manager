import { useState, type ReactNode } from "react";
import { normalize } from "./catalogModel";
import { t } from "./i18n";
import { lname } from "./branchModel";
import { MenuItem } from "./ui";

/** Lists with more sections than this get a box to find one by name. */
export const FIND_FROM = 10;

/**
 * A find box for a long list of sections, in English or Arabic. Sections already picked stay in the
 * list while searching, so finding one never hides a choice that was made.
 */
export function useSectionFind<T extends { id: string; name: { en: string; ar: string } }>(sections: T[], keep: readonly string[] = []): { shown: T[]; box: ReactNode } {
  const [query, setQuery] = useState("");
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const shown = words.length ? sections.filter((s) => keep.includes(s.id) || words.every((w) => normalize(`${s.name.en} ${s.name.ar}`).includes(w))) : sections;
  const box =
    sections.length > FIND_FROM ? (
      <div className="section-find">
        <input type="search" placeholder={t("Find a section")} aria-label={t("Find a section")} value={query} onChange={(e) => setQuery(e.target.value)} />
        {words.length > 0 && shown.length === 0 && <small className="muted">{t("No section matches.")}</small>}
      </div>
    ) : null;
  return { shown, box };
}

/** A menu of sections to jump to, with a find box when the list is long. */
export function SectionJump({ sections, onPick }: { sections: { id: string; name: { en: string; ar: string }; count: number }[]; onPick: (id: string) => void }) {
  const { shown, box } = useSectionFind(sections);
  return (
    <div role="menu">
      {box}
      <div className="menu-scroll">
        {shown.map((s) => (
          <MenuItem key={s.id} onClick={() => onPick(s.id)} hint={s.count}>
            {lname(s.name)}
          </MenuItem>
        ))}
      </div>
    </div>
  );
}
