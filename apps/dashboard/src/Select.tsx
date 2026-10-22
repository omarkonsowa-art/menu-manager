import { Children, Fragment, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { t } from "./i18n";
import { createPortal } from "react-dom";

/** Lists longer than this get a search box. */
const SEARCH_FROM = 30;

interface Opt {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
  /** Extra words the search box matches, e.g. the name in the other language (an option's data-search). */
  search?: string;
}

const text = (n: ReactNode): string =>
  Children.toArray(n)
    .map((c) => (typeof c === "string" || typeof c === "number" ? String(c) : isValidElement<{ children?: ReactNode }>(c) ? text(c.props.children) : ""))
    .join("");

/** Reads <option> and <optgroup> children the way a native select would. */
function optionsOf(children: ReactNode, group?: string): Opt[] {
  const out: Opt[] = [];
  for (const c of Children.toArray(children)) {
    if (!isValidElement(c)) continue;
    const el = c as ReactElement<{ value?: string | number; label?: string; disabled?: boolean; children?: ReactNode; "data-search"?: string }>;
    // Options built by a helper often come wrapped in a fragment; read through it like the DOM would.
    if (el.type === Fragment) out.push(...optionsOf(el.props.children, group));
    else if (el.type === "optgroup") out.push(...optionsOf(el.props.children, el.props.label));
    else if (el.type === "option") {
      const label = text(el.props.children);
      out.push({ value: el.props.value === undefined ? label : String(el.props.value), label, group, disabled: el.props.disabled, search: el.props["data-search"] });
    }
  }
  return out;
}

/**
 * An in-page dropdown that takes the same <option>/<optgroup> children and onChange(e) as a
 * native <select>, so the dashboard's lists look like the rest of the page instead of the
 * phone's or computer's own picker. Keyboard: arrows, Home/End, Enter, Escape, and typing a
 * letter jumps to the next option starting with it. Long lists open with a search box instead.
 */
export function Select({
  value,
  onChange,
  children,
  disabled,
  className = "",
  "aria-label": ariaLabel,
  title,
}: {
  value: string | number;
  onChange: (e: { target: { value: string } }) => void;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  title?: string;
  required?: boolean;
}) {
  const options = optionsOf(children);
  const current = String(value);
  const selected = options.find((o) => o.value === current);
  const [query, setQuery] = useState("");
  // Long lists (a whole catalog of dishes) get a search box at the top.
  const searchable = options.length > SEARCH_FROM;
  const q = query.trim().toLowerCase();
  const matches = (o: Opt, q: string) => !q || [o.label, o.group ?? "", o.search ?? ""].some((x) => x.toLowerCase().includes(q));
  const shown = (o: Opt) => matches(o, q);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();

  const place = () => {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom;
    const up = below < 240 && r.top > below;
    const maxHeight = Math.max(160, Math.min(320, (up ? r.top : below) - 12));
    // In Arabic the list hangs from the button's right edge, mirroring the layout.
    const side = document.documentElement.dir === "rtl" ? { right: document.documentElement.clientWidth - r.right } : { left: r.left };
    setPos({ position: "fixed", ...side, minWidth: r.width, maxHeight, ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }) });
  };
  const show = () => {
    if (disabled) return;
    place();
    setActive(Math.max(0, options.findIndex((o) => o.value === current)));
    setQuery("");
    setOpen(true);
  };
  const pick = (o: Opt | undefined) => {
    if (!o || o.disabled) return;
    setOpen(false);
    button.current?.focus();
    if (o.value !== current) onChange({ target: { value: o.value } });
  };

  useLayoutEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !button.current?.contains(e.target as Node) && !list.current?.contains(e.target as Node) && setOpen(false);
    const away = (e: Event) => !list.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", outside);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
    };
  }, [open]);

  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < options.length; i += dir) if (!options[i]!.disabled && shown(options[i]!)) return i;
    return from;
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") {
        e.preventDefault();
        button.current?.focus();
      }
      setOpen(false);
    } else if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => step(a, 1)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => step(a, -1)));
    else if (e.key === "Home") (e.preventDefault(), setActive(step(-1, 1)));
    else if (e.key === "End") (e.preventDefault(), setActive(step(options.length, -1)));
    else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), pick(options[active]));
    else if (e.key.length === 1 && !searchable) {
      const k = e.key.toLowerCase();
      const n = options.length;
      for (let j = 1; j <= n; j++) {
        const i = (active + j) % n;
        if (!options[i]!.disabled && options[i]!.label.trim().toLowerCase().startsWith(k)) return setActive(i);
      }
    }
  };

  let lastGroup: string | undefined;
  return (
    <>
      <button
        ref={button}
        type="button"
        className={`select ${className}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        onClick={(e) => {
          // Inside a <label>, the label's own click would reopen it.
          e.preventDefault();
          open ? setOpen(false) : show();
        }}
        onKeyDown={onKey}
      >
        <span className="select-value">{selected?.label ?? t("Choose…")}</span>
        <svg className="select-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open &&
        createPortal(
          <ul ref={list} id={id} role="listbox" className="select-list" style={pos} aria-label={ariaLabel}>
            {searchable && (
              <li role="presentation" className="select-search">
                <input
                  type="search"
                  autoFocus
                  value={query}
                  placeholder={t("Search")}
                  aria-label={t("Search")}
                  onChange={(e) => {
                    const next = e.target.value.trim().toLowerCase();
                    setQuery(e.target.value);
                    const first = options.findIndex((o) => !o.disabled && matches(o, next));
                    if (first >= 0) setActive(first);
                  }}
                  onKeyDown={(e) => e.key !== " " && onKey(e)}
                />
              </li>
            )}
            {options.map((o, i) => {
              if (!shown(o)) return null;
              const head = o.group !== lastGroup && o.group ? o.group : null;
              lastGroup = o.group;
              return [
                head && (
                  <li key={`g${i}`} role="presentation" className="select-group">
                    {head}
                  </li>
                ),
                <li
                  key={i}
                  id={`${id}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={o.value === current}
                  aria-disabled={o.disabled || undefined}
                  className={`select-option${i === active ? " active" : ""}${o.value === current ? " chosen" : ""}${o.group ? " in-group" : ""}`}
                  onMouseEnter={() => !o.disabled && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(o)}
                >
                  {o.label}
                </li>,
              ];
            })}
          </ul>,
          document.body,
        )}
    </>
  );
}
