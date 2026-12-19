// Look and feel: colours, fonts and sizes, kept per device in localStorage and applied as CSS variables on <html>.
// A theme is four colours plus a light/dark flag; every other shade (muted text, lines, code background) is mixed from those
// four in CSS, so a custom theme is four pickers and still looks coherent. Nothing here goes to the core: it is how this
// window looks, not how the agent behaves.

export interface Palette { name: string; dark: boolean; bg: string; panel: string; text: string; accent: string; accentFg: string }
export interface Theme {
  preset: string;            // a key of PRESETS, "auto" (follow the system), or "custom"
  custom: Palette;           // used when preset is "custom"; starts as a copy of whatever preset the person last used
  font: string;              // a key of FONTS, or "custom"
  customFont: string;        // a CSS font-family list, used when font is "custom"
  mono: string;              // a key of MONOS, or "custom"
  customMono: string;
  uiSize: number;            // interface zoom, percent
  chatSize: number;          // message text, px
  codeSize: number;          // code and tool output, px
}

/** Presets. The accents are chosen to be unlike each other and unlike the usual terracotta: violet, indigo, amber, lime, white, teal. */
export const PRESETS: Record<string, Palette> = {
  nocturne: { name: "Nocturne", dark: true, bg: "#0c0f14", panel: "#131822", text: "#e7ebf2", accent: "#8b7bff", accentFg: "#0b0a18" },
  daylight: { name: "Daylight", dark: false, bg: "#f6f7fb", panel: "#eceef6", text: "#161a26", accent: "#4a3fe0", accentFg: "#ffffff" },
  ember: { name: "Ember", dark: true, bg: "#101010", panel: "#1a1917", text: "#efece6", accent: "#f2b13c", accentFg: "#1a1203" },
  moss: { name: "Moss", dark: true, bg: "#0c120e", panel: "#131c16", text: "#e3eee6", accent: "#b4e05a", accentFg: "#0e1704" },
  graphite: { name: "Graphite", dark: true, bg: "#111113", panel: "#19191c", text: "#ececee", accent: "#f4f4f5", accentFg: "#111113" },
  frost: { name: "Frost", dark: false, bg: "#eef3f6", panel: "#e1e9ee", text: "#12202a", accent: "#0b7a8f", accentFg: "#ffffff" },
};
/** "auto" follows the system: Nocturne in the dark, Daylight in the light. */
export const AUTO = { dark: "nocturne", light: "daylight" } as const;

export const FONTS: Record<string, { name: string; stack: string }> = {
  instrument: { name: "Instrument Sans", stack: '"Instrument Sans Variable", ui-sans-serif, system-ui, sans-serif' },
  inter: { name: "Inter", stack: '"Inter Variable", ui-sans-serif, system-ui, sans-serif' },
  system: { name: "System", stack: 'ui-sans-serif, -apple-system, "Segoe UI", system-ui, sans-serif' },
  serif: { name: "Serif", stack: '"Iowan Old Style", "Palatino Linotype", Georgia, ui-serif, serif' },
};
export const MONOS: Record<string, { name: string; stack: string }> = {
  jetbrains: { name: "JetBrains Mono", stack: '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace' },
  system: { name: "System mono", stack: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
};

// Bounds are readable limits, not measurements: below ~12px text is hard to read, above ~20px a chat line holds too few words.
export const LIMITS = { uiSize: [85, 125], chatSize: [13, 20], codeSize: [11, 16] } as const;
export const DEFAULT_THEME: Theme = { preset: "auto", custom: { ...PRESETS.nocturne!, name: "Custom" }, font: "instrument", customFont: "", mono: "jetbrains", customMono: "", uiSize: 100, chatSize: 15, codeSize: 12.5 };
const KEY = "aiden.theme.v1";

const hex = (v: unknown, fallback: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);
const num = (v: unknown, [lo, hi]: readonly [number, number], fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
// A family list goes into a CSS custom property, so it must not be able to close the value early.
const family = (v: unknown) => (typeof v === "string" ? v.replace(/[;{}<>\\]/g, "").slice(0, 120).trim() : "");

/** Anything stored is re-checked on load: a hand-edited or older value falls back to the default for that field. */
export function parseTheme(raw: unknown): Theme {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>; const d = DEFAULT_THEME; const c = (o.custom ?? {}) as Record<string, unknown>;
  return {
    preset: typeof o.preset === "string" && (o.preset === "auto" || o.preset === "custom" || o.preset in PRESETS) ? o.preset : d.preset,
    custom: { name: "Custom", dark: typeof c.dark === "boolean" ? c.dark : d.custom.dark, bg: hex(c.bg, d.custom.bg), panel: hex(c.panel, d.custom.panel), text: hex(c.text, d.custom.text), accent: hex(c.accent, d.custom.accent), accentFg: hex(c.accentFg, d.custom.accentFg) },
    font: typeof o.font === "string" && (o.font === "custom" || o.font in FONTS) ? o.font : d.font, customFont: family(o.customFont),
    mono: typeof o.mono === "string" && (o.mono === "custom" || o.mono in MONOS) ? o.mono : d.mono, customMono: family(o.customMono),
    uiSize: num(o.uiSize, LIMITS.uiSize, d.uiSize), chatSize: num(o.chatSize, LIMITS.chatSize, d.chatSize), codeSize: num(o.codeSize, LIMITS.codeSize, d.codeSize),
  };
}
export function loadTheme(storage: Pick<Storage, "getItem"> = localStorage): Theme { try { return parseTheme(JSON.parse(storage.getItem(KEY) ?? "null")); } catch { return DEFAULT_THEME; } }
export function saveTheme(t: Theme, storage: Pick<Storage, "setItem"> = localStorage) { try { storage.setItem(KEY, JSON.stringify(t)); } catch { /* private mode or full: the theme still applies for this window */ } }

/** The palette a theme resolves to right now. */
export function paletteOf(t: Theme, systemDark: boolean): Palette {
  if (t.preset === "custom") return t.custom;
  const key = t.preset === "auto" ? (systemDark ? AUTO.dark : AUTO.light) : t.preset;
  return PRESETS[key] ?? PRESETS.nocturne!;
}

/** The CSS variables for a theme. Shades are mixed in CSS from the four colours, so they follow any custom choice. */
export function themeVars(t: Theme, systemDark: boolean): Record<string, string> {
  const p = paletteOf(t, systemDark); const mix = (a: string, pc: number, b: string) => `color-mix(in srgb, ${a} ${pc}%, ${b})`;
  const font = t.font === "custom" ? (t.customFont ? `${t.customFont}, ${FONTS.system!.stack}` : FONTS.instrument!.stack) : (FONTS[t.font] ?? FONTS.instrument!).stack;
  const mono = t.mono === "custom" ? (t.customMono ? `${t.customMono}, ${MONOS.system!.stack}` : MONOS.jetbrains!.stack) : (MONOS[t.mono] ?? MONOS.jetbrains!).stack;
  return {
    "--bg": p.bg, "--panel": p.panel, "--text": p.text, "--accent": p.accent, "--accent-fg": p.accentFg,
    "--muted": mix(p.text, 58, p.bg), "--line": mix(p.text, 13, p.panel), "--code": mix(p.text, 7, p.panel),
    "--ok": p.dark ? "#6fcf97" : "#1f7a45", "--err": p.dark ? "#f2877d" : "#b3261e", "--warn": p.dark ? "#e5b94b" : "#8f6400", "--info": p.dark ? "#86a9ff" : "#2f5fc4",
    "--add": p.dark ? "#16301f" : "#e3f3e8", "--del": p.dark ? "#3a1b18" : "#fbe6e3",
    "--font": font, "--mono": mono, "--fs-chat": `${t.chatSize}px`, "--fs-code": `${t.codeSize}px`, "--accent-soft": mix(p.accent, 16, p.panel),
  };
}

/** Apply a theme to a document. `zoom` scales every pixel size in the window at once, which is what "interface size" should do. */
export function applyTheme(t: Theme, doc: Document = document, systemDark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches) {
  const root = doc.documentElement; for (const [k, v] of Object.entries(themeVars(t, systemDark))) root.style.setProperty(k, v);
  root.style.setProperty("color-scheme", paletteOf(t, systemDark).dark ? "dark" : "light"); root.style.setProperty("zoom", String(t.uiSize / 100));
}
