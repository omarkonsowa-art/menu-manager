import { useEffect } from "react";

/**
 * On phones each row of a `table.table` is drawn as a card (phone.css), so every cell carries its
 * column heading in `data-label`, copied from the table's own header row. Headings are already
 * translated, and the copy follows them when the language or the rows change.
 */
export function usePhoneTableLabels() {
  useEffect(() => {
    let frame = 0;
    const label = () => {
      frame = 0;
      for (const table of document.querySelectorAll<HTMLTableElement>("table.table:not(.option-table)")) {
        const head = table.tHead?.rows[0];
        if (!head) continue;
        const names: string[] = [];
        for (const th of head.cells) for (let k = 0; k < th.colSpan; k++) names.push((th.textContent ?? "").trim());
        for (const body of table.tBodies)
          for (const row of body.rows) {
            let col = 0;
            for (const td of row.cells) {
              const name = td.colSpan > 1 ? "" : (names[col] ?? "");
              if (td.getAttribute("data-label") !== name) td.setAttribute("data-label", name);
              col += td.colSpan;
            }
          }
      }
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(label);
    };
    label();
    const watch = new MutationObserver(later);
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
}
