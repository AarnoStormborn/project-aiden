// Settings > Appearance: pick a preset or build your own (four colours, fonts, three sizes). Changes apply at once and are
// kept on this device (theme.ts); nothing is sent to the core.
import { useState } from "react";
import { DEFAULT_THEME, FONTS, LIMITS, MONOS, PRESETS, applyTheme, loadTheme, paletteOf, saveTheme, type Palette, type Theme } from "./theme.ts";

const systemDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

function Swatch({ id, p, on, onPick, label }: { id: string; p: Palette; on: boolean; onPick: () => void; label: string }) {
  return (
    <button className={`ap-card ${on ? "on" : ""}`} aria-pressed={on} aria-label={label} data-preset={id} onClick={onPick} style={{ background: p.bg, color: p.text, borderColor: on ? p.accent : undefined }}>
      <span className="ap-prev" style={{ background: p.panel }}><i style={{ background: p.accent }} /><i style={{ background: p.text, opacity: .55 }} /><i style={{ background: p.text, opacity: .25 }} /></span>
      <span className="ap-name">{label}</span>
    </button>
  );
}

export function Appearance() {
  const [t, setT] = useState<Theme>(() => loadTheme());
  const change = (patch: Partial<Theme>) => { const next = { ...t, ...patch }; setT(next); applyTheme(next); saveTheme(next); };
  const dark = systemDark();
  /** Start customising from what is on screen, so the first edit changes one thing rather than everything. */
  const editColour = (patch: Partial<Palette>) => change({ preset: "custom", custom: { ...(t.preset === "custom" ? t.custom : paletteOf(t, dark)), ...patch, name: "Custom" } });
  const cur = t.preset === "custom" ? t.custom : paletteOf(t, dark);
  const colours: [keyof Palette & ("bg" | "panel" | "text" | "accent" | "accentFg"), string][] = [["bg", "Background"], ["panel", "Surface"], ["text", "Text"], ["accent", "Accent"], ["accentFg", "Text on accent"]];
  const size = (k: "uiSize" | "chatSize" | "codeSize", label: string, unit: string, step: number) => (
    <label className="ap-row">{label}<input type="range" aria-label={label} min={LIMITS[k][0]} max={LIMITS[k][1]} step={step} value={t[k]} onChange={(e) => change({ [k]: Number(e.target.value) })} /><output>{t[k]}{unit}</output></label>
  );
  return (
    <section id="appearance" data-testid="appearance"><h3>Appearance</h3>
      <div className="ap-grid" role="group" aria-label="Theme">
        <Swatch id="auto" p={paletteOf({ ...t, preset: "auto" }, dark)} on={t.preset === "auto"} onPick={() => change({ preset: "auto" })} label="Match system" />
        {Object.entries(PRESETS).map(([id, p]) => <Swatch key={id} id={id} p={p} on={t.preset === id} onPick={() => change({ preset: id })} label={p.name} />)}
        <Swatch id="custom" p={t.custom} on={t.preset === "custom"} onPick={() => change({ preset: "custom", custom: paletteOf(t, dark) })} label="Custom" />
      </div>
      <details className="ap-custom" open={t.preset === "custom"}><summary>Customise colours</summary>
        <div className="ap-colours">
          {colours.map(([k, label]) => <label key={k} className="ap-colour">{label}<input type="color" aria-label={label} value={cur[k]} onChange={(e) => editColour({ [k]: e.target.value })} /><code>{cur[k]}</code></label>)}
          <label className="ap-colour">Dark theme<input type="checkbox" aria-label="Dark theme" checked={cur.dark} onChange={(e) => editColour({ dark: e.target.checked })} /><span className="meta">picks matching status colours</span></label>
        </div>
        <p className="meta">Muted text, lines and code backgrounds are mixed from these colours.</p>
      </details>
      <div className="ap-fonts">
        <label className="ap-row">Interface font
          <select aria-label="Interface font" value={t.font} onChange={(e) => change({ font: e.target.value })}>{Object.entries(FONTS).map(([id, f]) => <option key={id} value={id}>{f.name}</option>)}<option value="custom">Other installed font…</option></select>
          {t.font === "custom" && <input aria-label="Interface font name" placeholder="for example Avenir Next" value={t.customFont} onChange={(e) => change({ customFont: e.target.value })} />}</label>
        <label className="ap-row">Code font
          <select aria-label="Code font" value={t.mono} onChange={(e) => change({ mono: e.target.value })}>{Object.entries(MONOS).map(([id, f]) => <option key={id} value={id}>{f.name}</option>)}<option value="custom">Other installed font…</option></select>
          {t.mono === "custom" && <input aria-label="Code font name" placeholder="for example Fira Code" value={t.customMono} onChange={(e) => change({ customMono: e.target.value })} />}</label>
      </div>
      {size("uiSize", "Interface size", "%", 5)}{size("chatSize", "Message text", "px", 0.5)}{size("codeSize", "Code text", "px", 0.5)}
      <div className="ap-sample" aria-hidden="true"><div className="s-user">Fix add() in calc.py</div><p>The bug is the sign: <code>return a - b</code> should be <code>return a + b</code>.</p><pre><code>{"def add(a, b):\n    return a + b"}</code></pre></div>
      <button onClick={() => { setT(DEFAULT_THEME); applyTheme(DEFAULT_THEME); saveTheme(DEFAULT_THEME); }}>Reset appearance</button>
    </section>
  );
}
