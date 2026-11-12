/**
 * Keyboard behaviour for every in-page dialog (a `.dialog` inside a `.dialog-backdrop`), wherever it
 * is drawn, so each screen doesn't have to repeat it (audit: the catalog restore dialog left focus
 * on its trigger behind it, ignored Escape and dropped focus on the page body after Cancel):
 * - opening moves focus into the dialog (unless something in it already took focus, e.g. autoFocus),
 *   and marks it modal for screen readers;
 * - Tab and Shift+Tab stay inside the topmost dialog;
 * - Escape closes it the way clicking outside does (every backdrop closes its dialog on click);
 * - closing returns focus to whatever opened it, when that is still on the page.
 * The dish drawer (a `.drawer` beside a `.drawer-scrim`) gets the same focus handling; it closes on
 * Escape itself, since closing may first ask about unsaved changes.
 * Escape inside an open picker in a dialog (a select, a menu, a colour picker) closes only the picker.
 */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const openers = new WeakMap<HTMLElement, HTMLElement | null>();
/** The last element focused outside any dialog: the opener when a field in the dialog took focus first (autoFocus). */
let lastOutside: HTMLElement | null = null;

const MODAL = ".dialog-backdrop > .dialog, .drawer-layer > .drawer";

const topDialog = () => {
  const all = document.querySelectorAll<HTMLElement>(MODAL);
  return all[all.length - 1] ?? null;
};

const focusables = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);

function opened(dialog: HTMLElement) {
  if (openers.has(dialog)) return;
  const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  // The opener is what had focus outside this dialog (before an autoFocus field inside took it).
  openers.set(dialog, active && !dialog.contains(active) ? active : lastOutside);
  if (!dialog.getAttribute("role")) dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  if (!dialog.hasAttribute("aria-label") && !dialog.hasAttribute("aria-labelledby")) {
    const heading = dialog.querySelector("h1, h2, h3");
    if (heading?.textContent) dialog.setAttribute("aria-label", heading.textContent);
  }
  if (dialog.contains(document.activeElement)) return;
  // A field first (most dialogs ask for something), else the first control, else the dialog itself.
  const target = dialog.querySelector<HTMLElement>("input:not([disabled]):not([type=hidden]):not([type=checkbox]):not([type=radio]), select:not([disabled]), textarea:not([disabled])") ?? focusables(dialog)[0];
  if (target) target.focus();
  else {
    dialog.tabIndex = -1;
    dialog.focus();
  }
}

function closed(dialog: HTMLElement) {
  const opener = openers.get(dialog);
  openers.delete(dialog);
  // Only when focus was lost with the dialog: a dialog that opened another screen keeps that one's focus.
  if (opener?.isConnected && (document.activeElement === document.body || document.activeElement === null)) opener.focus();
}

function onKey(e: KeyboardEvent) {
  const dialog = topDialog();
  if (!dialog) return;
  if (e.key === "Escape") {
    // An open picker inside the dialog closes first, on its own Escape; the drawer closes itself.
    if (dialog.querySelector('[aria-haspopup][aria-expanded="true"]') || !dialog.parentElement?.matches(".dialog-backdrop")) return;
    e.preventDefault();
    e.stopPropagation();
    (dialog.parentElement as HTMLElement).click();
    return;
  }
  if (e.key !== "Tab") return;
  const items = focusables(dialog);
  if (!items.length) {
    e.preventDefault();
    return;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const inside = dialog.contains(document.activeElement);
  if (e.shiftKey && (document.activeElement === first || !inside)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
    e.preventDefault();
    first.focus();
  }
}

let installed = false;

export function installDialogFocus(root: Node = document.body) {
  if (installed) return;
  installed = true;
  const scan = (nodes: NodeList, fn: (d: HTMLElement) => void) => {
    for (const n of nodes) {
      if (!(n instanceof HTMLElement)) continue;
      if (n.matches(MODAL)) fn(n);
      n.querySelectorAll<HTMLElement>(MODAL).forEach(fn);
    }
  };
  new MutationObserver((records) => {
    for (const r of records) {
      scan(r.removedNodes, closed);
      scan(r.addedNodes, opened);
    }
  }).observe(root, { childList: true, subtree: true });
  document.addEventListener("keydown", onKey, true);
  document.addEventListener(
    "focusin",
    (e) => {
      if (e.target instanceof HTMLElement && !e.target.closest(MODAL)) lastOutside = e.target;
    },
    true,
  );
}
