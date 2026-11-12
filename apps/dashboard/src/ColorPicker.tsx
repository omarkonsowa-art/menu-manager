import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { t } from "./i18n";

/* ----- color math: hex in and out, HSV for the picking square, RGB and HSL for the fields ----- */

type Rgb = [number, number, number];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const isHex = (v: string) => /^#[0-9a-fA-F]{6}$/.test(v);
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = ([r, g, b]: Rgb) => "#" + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("").toUpperCase();

function rgbToHsv([r, g, b]: Rgb): [number, number, number] {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z), d = max - Math.min(x, y, z);
  const h = d === 0 ? 0 : max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h * 60, max === 0 ? 0 : d / max, max];
}
function hsvToRgb(h: number, s: number, v: number): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return [f(5), f(3), f(1)];
}
function rgbToHsl([r, g, b]: Rgb): Rgb {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z), min = Math.min(x, y, z), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h = d === 0 ? 0 : max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [Math.round(h * 60) % 360, Math.round(s * 100), Math.round(l * 100)];
}
function hslToRgb(h: number, s: number, l: number): Rgb {
  const [S, L] = [s / 100, l / 100];
  const a = S * Math.min(L, 1 - L);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return (L - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
  };
  return [f(0), f(8), f(4)];
}

/**
 * A color swatch that opens a picker in the page: a square and a hue bar to pick by eye, and the
 * same color as HEX, RGB and HSL, all shown at once so any of them can be typed in.
 */
export function ColorField({ value, onChange, label, onOpen, swatches }: { value: string; onChange: (hex: string) => void; label: string; onOpen?: () => void; swatches?: Swatch[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => (document.removeEventListener("pointerdown", away), document.removeEventListener("keydown", esc));
  }, [open]);
  const hex = isHex(value) ? value.toUpperCase() : "#000000";
  return (
    <div className="color-field" ref={box}>
      <button
        type="button"
        className={`color-chip${open ? " open" : ""}`}
        aria-label={t("{name}: {hex}", { name: label, hex })}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        <span className="color-dot" style={{ background: hex }} />
        <bdi dir="ltr" className="color-hex">
          {hex}
        </bdi>
      </button>
      {open && <ColorPanel value={hex} onChange={onChange} label={label} swatches={swatches} />}
    </div>
  );
}

/** A colour offered in the picker, such as one from the brand kit. */
export interface Swatch {
  name: string;
  hex: string;
  palette?: string;
}

function ColorPanel({ value, onChange, label, swatches }: { value: string; onChange: (hex: string) => void; label: string; swatches?: Swatch[] }) {
  // Hue and saturation live here too, so dragging through grey or black doesn't lose them.
  const [hsv, setHsv] = useState(() => rgbToHsv(toRgb(value)));
  const shown = toHex(hsvToRgb(...hsv));
  useEffect(() => {
    if (value !== shown) setHsv(rgbToHsv(toRgb(value)));
    // Only an outside change (a typed field, undo) re-seeds the square.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const pickHsv = (next: [number, number, number]) => {
    setHsv(next);
    onChange(toHex(hsvToRgb(...next)));
  };
  const area = useRef<HTMLDivElement>(null);
  const drag = (e: ReactPointerEvent) => {
    const r = area.current!.getBoundingClientRect();
    pickHsv([hsv[0], clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)]);
  };
  const rgb = toRgb(value);
  const hsl = rgbToHsl(rgb);
  return (
    <div className="color-panel" role="dialog" aria-label={label} dir="ltr">
      <div
        ref={area}
        className="color-area"
        style={{ backgroundColor: `hsl(${hsv[0]} 100% 50%)` }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag(e);
        }}
        onPointerMove={(e) => e.buttons === 1 && drag(e)}
      >
        <span className="color-knob" style={{ left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%`, background: value }} />
      </div>
      {!!swatches?.length && (
        <div className="color-swatches" role="group" aria-label={t("Brand colours")}>
          {swatches.map((w) => (
            <button
              key={w.hex}
              type="button"
              className={`color-swatch${w.hex === value.toUpperCase() ? " on" : ""}`}
              style={{ background: w.hex }}
              title={[w.palette, w.name, w.hex].filter(Boolean).join(" · ")}
              aria-label={t("{name}: {hex}", { name: w.name || w.palette || t("Brand colours"), hex: w.hex })}
              onClick={() => pickHsv(rgbToHsv(toRgb(w.hex)))}
            />
          ))}
        </div>
      )}
      <input className="hue" type="range" min={0} max={359} value={Math.round(hsv[0])} aria-label={t("Hue")} onChange={(e) => pickHsv([Number(e.target.value), hsv[1], hsv[2]])} />
      <div className="color-formats">
        <span className="color-format">HEX</span>
        <TextNum className="wide" label="HEX" value={value} valid={isHex} onCommit={(v) => onChange(v.toUpperCase())} />
        <span className="color-format">RGB</span>
        <Triple values={rgb} max={[255, 255, 255]} labels={["R", "G", "B"]} onCommit={(v) => onChange(toHex(v))} />
        <span className="color-format">HSL</span>
        <Triple values={hsl} max={[359, 100, 100]} labels={["H", "S %", "L %"]} onCommit={(v) => onChange(toHex(hslToRgb(...v)))} />
      </div>
    </div>
  );
}

/** A field that keeps what is typed until it is a whole valid value, then hands it on. */
function TextNum({ value, valid, onCommit, label, className }: { value: string; valid: (v: string) => boolean; onCommit: (v: string) => void; label: string; className?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      className={className}
      aria-label={label}
      value={text}
      spellCheck={false}
      onChange={(e) => {
        const v = e.target.value.trim();
        setText(e.target.value);
        if (valid(v)) onCommit(v);
      }}
      onBlur={() => setText(value)}
    />
  );
}

function Triple({ values, max, labels, onCommit }: { values: Rgb; max: Rgb; labels: [string, string, string]; onCommit: (v: Rgb) => void }) {
  return (
    <span className="color-triple">
      {values.map((v, i) => (
        <TextNum
          key={i}
          label={labels[i]!}
          value={String(Math.round(v))}
          valid={(x) => /^\d{1,3}$/.test(x) && Number(x) <= max[i]!}
          onCommit={(x) => onCommit(values.map((y, j) => (j === i ? Number(x) : y)) as Rgb)}
        />
      ))}
    </span>
  );
}
