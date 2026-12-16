import { useId, type ReactNode } from "react";
import { View } from "react-native";
import Svg, { Circle, Defs, Ellipse, G, Mask, Path, Polygon, Rect, Text as SvgText } from "react-native-svg";
import { colors, fonts } from "./theme";

/*
 * One stamp of the Mabroom passport (Omar's Alexandria brief, Dec 2026): an original flat, retro
 * poster illustration on perforated paper. Collected pieces show the art through torn-paper masks;
 * pieces not collected yet stay completely blank (no outline, no faded preview). A finished stamp
 * can carry a postmark. Pieces are numbered left to right, top to bottom in a two-column grid, the
 * same numbering as the API's reveal orders (apps/api/src/loyalty-stamps.ts).
 */

const SEA = "#2B4A63";
const SKY = "#F6C453";
const W = 200;
const H = 250;
/** The picture inside the paper margin. */
const X0 = 14;
const X1 = 186;
const Y0 = 14;
const Y1 = 236;
const MID = 100;

/** Small fixed offsets so torn edges look hand-torn but never change between renders. */
const JIT = [0, 5, -3, 4, -2, 6, -4, 3, -5, 2, -1, 5, -3];
const jag = (i: number) => JIT[i % JIT.length]!;

type Pt = [number, number];

/** A torn horizontal line across the picture at y, with a point exactly on the centre seam. */
function hLine(y: number, seed: number): Pt[] {
  const pts: Pt[] = [[X0, y]];
  for (let x = X0 + 14, i = 1; x < X1; x += 14, i++) pts.push([x, y + jag(i + seed)]);
  pts.push([MID, y + jag(seed)], [X1, y]);
  return pts.sort((a, b) => a[0] - b[0]).filter((p, i, all) => i === 0 || p[0] !== all[i - 1]![0]);
}

/** The torn centre seam from top to bottom, with a point on every row line. */
function vSeam(ys: number[], hl: Pt[][]): Pt[] {
  const pts: Pt[] = [];
  for (let r = 0; r < ys.length - 1; r++) {
    const top = hl[r]!.find((p) => p[0] === MID)![1];
    pts.push([MID, top]);
    const bottom = ys[r + 1]!;
    for (let y = ys[r]! + 15, i = 0; y < bottom - 6; y += 15, i++) pts.push([MID + jag(i + r * 3 + 2), y]);
  }
  pts.push([MID, Y1]);
  return pts;
}

const between = (line: Pt[], from: number, to: number) => line.filter((p) => p[0] >= from && p[0] <= to);
const rowsOf = (seam: Pt[], top: number, bottom: number) => seam.filter((p) => p[1] >= top && p[1] <= bottom);

/** The torn-paper outline of each piece, for n pieces in a two-column grid (an odd last piece spans the row). */
export function piecePolygons(n: number): Pt[][] {
  const rows = Math.ceil(n / 2);
  const ys = Array.from({ length: rows + 1 }, (_, k) => Math.round(Y0 + ((Y1 - Y0) * k) / rows));
  const hl = ys.map((y, k) => (k === 0 || k === rows ? ([[X0, y], [MID, y], [X1, y]] as Pt[]) : hLine(y, k * 4)));
  const seam = vSeam(ys, hl);
  const out: Pt[][] = [];
  for (let r = 0; r < rows; r++) {
    const top = hl[r]!;
    const bottom = hl[r + 1]!;
    const yTop = top.find((p) => p[0] === MID)![1];
    const yBottom = bottom.find((p) => p[0] === MID)![1];
    const side = rowsOf(seam, yTop, yBottom);
    const single = r === rows - 1 && n % 2 === 1;
    if (single) {
      out.push([...top, ...[...bottom].reverse()]);
      continue;
    }
    // Left piece: top edge left to the seam, down the seam, bottom edge back to the left.
    out.push([...between(top, X0, MID), ...side.slice(1, -1), ...between(bottom, X0, MID).reverse()]);
    // Right piece: from the seam along the top, down the right side, back along the bottom, up the seam.
    out.push([...between(top, MID, X1), ...between(bottom, MID, X1).reverse(), ...[...side].reverse().slice(1, -1)]);
  }
  return out;
}

const pts = (p: Pt[]) => p.map(([x, y]) => `${x},${y}`).join(" ");

/** The scalloped perforated edge of the paper. */
const EDGE = (() => {
  const r = 4;
  const step = 10;
  let d = "M0 0";
  for (let x = 5; x < W; x += step) d += ` L${x - r} 0 A${r} ${r} 0 0 0 ${x + r} 0`;
  d += ` L${W} 0`;
  for (let y = 5; y < H; y += step) d += ` L${W} ${y - r} A${r} ${r} 0 0 0 ${W} ${y + r}`;
  d += ` L${W} ${H}`;
  for (let x = W - 5; x > 0; x -= step) d += ` L${x + r} ${H} A${r} ${r} 0 0 0 ${x - r} ${H}`;
  d += ` L0 ${H}`;
  for (let y = H - 5; y > 0; y -= step) d += ` L0 ${y + r} A${r} ${r} 0 0 0 0 ${y - r}`;
  return `${d} Z`;
})();

const WAVES = (list: [number, number][]) => list.map(([x, y]) => `M${x} ${y} q6 -5 12 0 t12 0`).join(" ");

/** The four Alexandria designs, plus a plain one for any design the app doesn't know yet. */
const ART: Record<string, { en: string; ar: string; num: string; draw: () => ReactNode }> = {
  qaitbay: {
    en: "QAITBAY",
    ar: "قلعة قايتباي",
    num: "١",
    draw: () => (
      <>
        <Rect x={14} y={14} width={172} height={140} fill={SKY} />
        <Circle cx={146} cy={66} r={30} fill={colors.orange} />
        <Path d="M14 44 h40 M22 52 h26 M126 112 h44 M134 120 h30" stroke={colors.card} strokeWidth={3} strokeLinecap="round" opacity={0.8} />
        <Path d="M30 152 L44 130 L60 126 L150 126 L162 134 L172 152 Z" fill={colors.forest} />
        <Rect x={54} y={98} width={92} height={30} fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Path d="M54 98 v-6 h8 v6 M70 98 v-6 h8 v6 M122 98 v-6 h8 v6 M138 98 v-6 h8 v6" fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Rect x={66} y={78} width={68} height={22} fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Path d="M66 78 v-5 h7 v5 M80 78 v-5 h7 v5 M113 78 v-5 h7 v5 M127 78 v-5 h7 v5" fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Rect x={84} y={46} width={14} height={32} fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Path d="M82 46 h18 M84 40 a7 7 0 0 1 14 0 Z M91 33 v-6" fill={colors.orange} stroke={colors.ink} strokeWidth={2} />
        <Path d="M76 106 v10 M90 106 v10 M110 106 v10 M124 106 v10 M100 84 v10 M88 56 v8" stroke={colors.ink} strokeWidth={3} strokeLinecap="round" />
        <Path d="M92 128 v-12 a8 8 0 0 1 16 0 v12" fill={colors.ink} />
        <Rect x={14} y={150} width={172} height={58} fill={SEA} />
        <Path d={WAVES([[22, 164], [62, 176], [110, 168], [30, 190], [120, 194]])} fill="none" stroke={colors.cream} strokeWidth={2} strokeLinecap="round" />
        <Path d="M146 172 l26 0 l-4 8 l-20 0 Z" fill={colors.ink} />
        <Path d="M158 172 l0 -34 l14 30 Z" fill={colors.orange} stroke={colors.ink} strokeWidth={1.5} />
        <Rect x={14} y={208} width={172} height={28} fill={colors.forest} />
      </>
    ),
  },
  tram: {
    en: "THE TRAM",
    ar: "ترام الرمل",
    num: "٢",
    draw: () => (
      <>
        <Rect x={14} y={14} width={172} height={222} fill={SKY} />
        <Path d="M14 120 h20 v-40 h18 v24 h16 v-50 h22 v66 h14 v-30 h20 v30 h16 v-58 h24 v58 h22 v40 h-172 Z" fill={colors.orange} />
        <Path d="M14 40 L186 54" stroke={colors.ink} strokeWidth={1.5} />
        <Path d="M100 47 l-10 30 M100 47 l10 30" stroke={colors.ink} strokeWidth={2} />
        <Rect x={34} y={78} width={132} height={84} rx={10} fill={colors.sunshine} stroke={colors.ink} strokeWidth={2.5} />
        <Rect x={34} y={130} width={132} height={32} fill={SEA} stroke={colors.ink} strokeWidth={2.5} />
        {[46, 74, 104, 132].map((x) => (
          <Rect key={x} x={x} y={90} width={22} height={28} rx={3} fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        ))}
        <Rect x={14} y={162} width={172} height={46} fill={colors.forest} />
        <Path d="M14 176 h172 M14 192 h172" stroke={colors.cream} strokeWidth={2} strokeDasharray="10 6" />
        <Circle cx={62} cy={164} r={8} fill={colors.ink} />
        <Circle cx={138} cy={164} r={8} fill={colors.ink} />
        <Rect x={14} y={208} width={172} height={28} fill={SEA} />
      </>
    ),
  },
  bridge: {
    en: "STANLEY",
    ar: "كوبري ستانلي",
    num: "٣",
    draw: () => (
      <>
        <Rect x={14} y={14} width={172} height={130} fill={SKY} />
        <Circle cx={60} cy={74} r={26} fill={colors.orange} />
        <Rect x={14} y={140} width={172} height={68} fill={SEA} />
        <Path d="M14 136 h172 v14 h-172 Z" fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Path d="M24 150 a14 18 0 0 1 28 0 M60 150 a14 18 0 0 1 28 0 M112 150 a14 18 0 0 1 28 0 M148 150 a14 18 0 0 1 28 0" fill={SEA} stroke={colors.ink} strokeWidth={2} />
        <Rect x={88} y={84} width={24} height={66} fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Path d="M86 84 h28 M90 84 a10 12 0 0 1 20 0 M100 72 v-10" fill={colors.forest} stroke={colors.ink} strokeWidth={2} />
        <Rect x={94} y={100} width={12} height={18} rx={6} fill={colors.ink} />
        <Rect x={20} y={110} width={16} height={26} fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Rect x={164} y={110} width={16} height={26} fill={colors.cream} stroke={colors.ink} strokeWidth={2} />
        <Path d={WAVES([[28, 170], [110, 184], [60, 196]])} fill="none" stroke={colors.cream} strokeWidth={2} strokeLinecap="round" />
        <Rect x={14} y={208} width={172} height={28} fill={colors.forest} />
      </>
    ),
  },
  library: {
    en: "THE LIBRARY",
    ar: "المكتبة",
    num: "٤",
    draw: () => (
      <>
        <Rect x={14} y={14} width={172} height={194} fill={SKY} />
        <Circle cx={150} cy={56} r={22} fill={colors.orange} />
        <Rect x={24} y={118} width={70} height={32} fill="#B9AE98" stroke={colors.ink} strokeWidth={2} />
        <Path d="M32 128 h8 M46 128 h6 M58 128 h10 M74 128 h8 M34 140 h10 M50 140 h8 M64 140 h12" stroke={colors.ink} strokeWidth={2} strokeLinecap="round" />
        <G transform="rotate(-16 120 136)">
          <Ellipse cx={120} cy={136} rx={88} ry={30} fill={colors.cream} stroke={colors.ink} strokeWidth={2.4} />
          <Ellipse cx={120} cy={136} rx={60} ry={20} fill="none" stroke={colors.ink} strokeWidth={1.4} />
          <Path d="M60 116 v40 M80 109 v54 M100 106 v60 M120 106 v60 M140 106 v60 M160 109 v54 M180 116 v40" stroke={colors.ink} strokeWidth={1.2} />
        </G>
        <Rect x={14} y={150} width={172} height={58} fill={SEA} />
        <Path d={WAVES([[30, 168], [100, 176], [48, 192]])} fill="none" stroke={colors.cream} strokeWidth={2} strokeLinecap="round" />
        <Rect x={14} y={146} width={172} height={8} fill={colors.forest} />
        <Rect x={14} y={208} width={172} height={28} fill={colors.forest} />
      </>
    ),
  },
};

const PLAIN = {
  en: "",
  ar: "",
  num: "",
  draw: () => (
    <>
      <Rect x={14} y={14} width={172} height={150} fill={SKY} />
      <Circle cx={100} cy={96} r={40} fill={colors.orange} />
      <Rect x={14} y={150} width={172} height={58} fill={SEA} />
      <Path d={WAVES([[30, 168], [100, 176], [48, 192], [130, 196]])} fill="none" stroke={colors.cream} strokeWidth={2} strokeLinecap="round" />
      <Rect x={14} y={208} width={172} height={28} fill={colors.forest} />
    </>
  ),
};

export const knownArt = (art: string | null | undefined) => !!art && art in ART;

export interface StampProps {
  /** The design key from the API (qaitbay, tram…); unknown or null draws a plain stamp. */
  art: string | null;
  /** Pieces collected, and how many make the stamp. */
  pieces: number;
  of: number;
  /** Which piece appears 1st, 2nd…; default left to right, top to bottom. */
  order?: number[];
  /** A finished stamp's postmark date, like "16 DEC 26". */
  postmark?: string | null;
  /** The English and Arabic name for the band, for designs the app doesn't know. */
  name?: { en: string; ar: string } | null;
  width: number;
  label: string;
  /**
   * For motion: "pieces" draws only the `only` pieces on clear paper (a torn fragment that flies in),
   * "postmark" draws only the postmark (it lands on a finished stamp). Default draws everything.
   */
  layer?: "all" | "pieces" | "postmark";
  only?: number[];
}

export function Stamp({ art, pieces, of, order, postmark, name, width, label, layer = "all", only }: StampProps) {
  const raw = useId();
  const id = `m${raw.replace(/[^A-Za-z0-9]/g, "")}`;
  const n = Math.max(0, Math.min(of, pieces));
  const shapes = piecePolygons(of);
  const sequence = order && order.length === of ? order : shapes.map((_, i) => i);
  const got = new Set(layer === "pieces" ? (only ?? []) : sequence.slice(0, n));
  const paper = layer === "all";
  const art_ = layer !== "postmark";
  const design = (art && ART[art]) || { ...PLAIN, en: name?.en.toUpperCase() ?? "", ar: name?.ar ?? "" };
  const torn = layer === "pieces" || (n > 0 && n < of);
  return (
    <View style={{ width, aspectRatio: 212 / 262, direction: "ltr" }} accessible={paper} accessibilityRole={paper ? "image" : undefined} accessibilityLabel={paper ? label : undefined} pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="-6 -6 212 262">
        <Defs>
          <Mask id={id} x={0} y={0} width={W} height={H} maskUnits="userSpaceOnUse">
            <Rect x={0} y={0} width={W} height={H} fill="black" />
            {shapes.map((p, i) => (got.has(i) ? <Polygon key={i} points={pts(p)} fill="white" /> : null))}
          </Mask>
        </Defs>
        {paper && <Path d={EDGE} fill={colors.ink} opacity={0.1} transform="translate(2 3)" />}
        {paper && <Path d={EDGE} fill={colors.card} stroke={colors.line} strokeWidth={0.8} />}
        {paper && <Rect x={X0} y={Y0} width={X1 - X0} height={Y1 - Y0} fill="none" stroke={colors.line} strokeWidth={0.8} strokeDasharray="2 3" />}
        {art_ && got.size > 0 && (
          <G mask={`url(#${id})`}>
            {design.draw()}
            <SvgText x={22} y={227} fontFamily={fonts.en.heading} fontSize={11} fill={colors.cream}>
              {design.en}
            </SvgText>
            <SvgText x={178} y={228} textAnchor="end" fontFamily={fonts.ar.heading} fontSize={14} fill={colors.sunshine}>
              {design.ar}
            </SvgText>
            <SvgText x={22} y={34} fontFamily={fonts.en.heading} fontSize={16} fill={colors.ink}>
              {design.num}
            </SvgText>
            {torn && shapes.map((p, i) => (got.has(i) ? <Polygon key={i} points={pts(p)} fill="none" stroke={colors.card} strokeWidth={2.2} strokeLinejoin="round" /> : null))}
          </G>
        )}
        {postmark && layer !== "pieces" ? (
          <G transform="rotate(-14 136 176)" opacity={0.82}>
            <Path d="M40 160 q10 -6 20 0 t20 0 t20 0 M40 170 q10 -6 20 0 t20 0 t20 0 M40 180 q10 -6 20 0 t20 0 t20 0 M40 190 q10 -6 20 0 t20 0 t20 0" fill="none" stroke={colors.ink} strokeWidth={2.4} />
            <Circle cx={140} cy={176} r={36} fill="none" stroke={colors.ink} strokeWidth={2.6} />
            <Circle cx={140} cy={176} r={29} fill="none" stroke={colors.ink} strokeWidth={1.4} />
            <SvgText x={140} y={166} textAnchor="middle" fontFamily={fonts.en.heading} fontSize={8.5} fill={colors.ink}>
              ALEXANDRIA
            </SvgText>
            <SvgText x={140} y={181} textAnchor="middle" fontFamily={fonts.en.heading} fontSize={10} fill={colors.ink}>
              {postmark}
            </SvgText>
            <SvgText x={140} y={196} textAnchor="middle" fontFamily={fonts.ar.heading} fontSize={11} fill={colors.ink}>
              الإسكندرية
            </SvgText>
          </G>
        ) : null}
      </Svg>
    </View>
  );
}

/** The postmark date: "16 DEC 26", in Cairo. */
export const postmarkDate = (iso: string) => {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "2-digit", timeZone: "Africa/Cairo" }).formatToParts(d);
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("day")} ${get("month").toUpperCase()} ${get("year")}`;
};
