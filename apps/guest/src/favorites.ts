import type { Locale } from "@menu/core";
import { UI } from "./view";

/*
 * Favorites (PRD section 6): a heart on each dish and a Favorites chip that shows only those
 * dishes. Kept on this phone per brand and product id, so they follow the guest across the
 * brand's branches, apart from the Order list. Clearing browser data removes them. The hearts are
 * added here rather than drawn by the server, so the page stays light.
 */

const HEART = '<svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10Z"/></svg>';

{
  const key = `menu-fav:${JSON.parse(document.getElementById("menu-meta")!.textContent!).brandId}`;
  let favs: string[] = [];
  try {
    favs = JSON.parse(localStorage.getItem(key) || "[]");
  } catch {
    /* private mode: favorites last until the page closes */
  }
  const main = document.getElementById("main")!;
  const chips = document.getElementById("chips")!;
  const t = () => UI[document.documentElement.lang as Locale];
  let only = false;

  const draw = () => {
    observer.disconnect();
    const ui = t();
    for (const d of main.querySelectorAll<HTMLElement>(".dish")) {
      let b = d.querySelector<HTMLButtonElement>(".fav");
      if (!b) {
        const row = d.querySelector(".price-row")!;
        const acts = row.querySelector(".acts") ?? row.appendChild(Object.assign(document.createElement("span"), { className: "acts" }));
        acts.insertAdjacentHTML("afterbegin", `<button type="button" class="fav">${HEART}</button>`);
        b = acts.firstElementChild as HTMLButtonElement;
      }
      const on = favs.includes(d.dataset.productId!);
      d.classList.toggle("is-fav", on);
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", ui.favorite);
    }
    // The chip shows once something is a favorite; the note says where they live and what isn't on now.
    let chip = chips.querySelector<HTMLButtonElement>(".favchip");
    if (!chip) {
      chips.insertAdjacentHTML("afterbegin", `<button type="button" class="chip favchip"></button>`);
      chip = chips.firstElementChild as HTMLButtonElement;
    }
    chip.innerHTML = HEART + ui.favorites;
    chip.hidden = !favs.length && !only;
    chip.setAttribute("aria-pressed", String(only));
    main.classList.toggle("favs", only);
    let note = document.getElementById("favnote");
    if (!note) {
      main.insertAdjacentHTML("beforebegin", `<p class="favnote" id="favnote"></p>`);
      note = document.getElementById("favnote")!;
    }
    note.hidden = !only;
    const missing = favs.filter((id) => !main.querySelector(`.dish[data-product-id="${CSS.escape(id)}"]`)).length;
    note.textContent = (missing ? `${ui.favsGone(missing)} ` : "") + ui.favsNote;
    observer.observe(main, { childList: true });
    observer.observe(chips, { childList: true });
  };
  // The menu redraws on a language switch; put the hearts back.
  const observer = new MutationObserver(draw);

  document.addEventListener(
    "click",
    (e) => {
      const el = e.target as Element;
      const b = el.closest(".fav");
      if (b) {
        // A heart never opens the dish.
        e.stopPropagation();
        const id = b.closest<HTMLElement>(".dish")!.dataset.productId!;
        favs = favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id];
        try {
          localStorage.setItem(key, JSON.stringify(favs));
        } catch {
          /* still favorite until the page closes */
        }
      } else if (el.closest(".favchip")) {
        only = !only;
        scrollTo({ top: 0 });
      } else return;
      draw();
    },
    true,
  );
  draw();
}
