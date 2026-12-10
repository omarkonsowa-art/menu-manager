/**
 * Mabroom's brand kit (Dec 2026) as the design canvas uses it. Contrast rules that matter:
 * orange buttons take ink text (white on orange is 3.1:1), and orange or kiwi text never sits on
 * cream or forest.
 */
export const colors = {
  sunshine: "#FFC926",
  cream: "#F3E8CC",
  orange: "#F96015",
  tomato: "#D52518",
  forest: "#18542A",
  kiwi: "#9ABC05",
  ink: "#14110F",
  card: "#FFFBF0",
  line: "#E3D3AC",
  muted: "#5C534B",
} as const;

/** Heavy display type for headings (Archivo Black, Lalezar for Arabic), plain sans for body text. */
export const fonts = {
  en: { heading: "ArchivoBlack_400Regular", body: "Archivo_400Regular", bodyBold: "Archivo_700Bold" },
  ar: { heading: "Lalezar_400Regular", body: "IBMPlexSansArabic_400Regular", bodyBold: "IBMPlexSansArabic_700Bold" },
} as const;

export const radius = { card: 18, pill: 999 } as const;
