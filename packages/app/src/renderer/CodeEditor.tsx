// The code editor: CodeMirror 6 (dependency reason: a real editor needs selection, undo, search, indentation, highlighting and IME
// handling; writing those is a project of its own). Themed from the app's CSS variables so it follows light/dark.
import { useEffect, useRef } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting, type LanguageSupport } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { tags as t } from "@lezer/highlight";

const lightOrDark = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: "var(--accent)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--ok)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--warn)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--muted)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.className, t.typeName, t.tagName], color: "var(--info, #6fb7e8)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--text)" },
  { tag: [t.heading], color: "var(--accent)", fontWeight: "600" }, { tag: t.strong, fontWeight: "600" }, { tag: t.emphasis, fontStyle: "italic" }, { tag: t.link, color: "var(--info, #6fb7e8)", textDecoration: "underline" },
  { tag: t.invalid, color: "var(--err)" },
]);
const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--text)", backgroundColor: "transparent", fontSize: "12.5px" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "20px", overflow: "auto" },
  ".cm-content": { caretColor: "var(--accent)", padding: "8px 0" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--muted)", border: "none", paddingLeft: "6px" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "36px", padding: "0 10px 0 4px" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--text) 5%, transparent)" }, ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text)" },
  "&.cm-focused": { outline: "none" }, "&.cm-focused .cm-cursor": { borderLeftColor: "var(--accent)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--accent) 28%, transparent) !important" },
  ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 25%, transparent)", outline: "none" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--warn) 30%, transparent)" }, ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--warn) 55%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--text)", borderColor: "var(--line)" },
  ".cm-panel input, .cm-panel button": { font: "inherit", color: "var(--text)" }, ".cm-textfield": { backgroundColor: "var(--bg)", border: "1px solid var(--line)", borderRadius: "6px" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "var(--raised, var(--panel))", border: "1px solid var(--line)", borderRadius: "6px" },
});

/** Language by extension, loaded on demand so the editor opens fast and the bundle splits by language. */
export async function languageFor(path: string): Promise<LanguageSupport | undefined> {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "py": return (await import("@codemirror/lang-python")).python();
    case "ts": case "tsx": case "mts": case "cts": return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: ext === "tsx" });
    case "js": case "jsx": case "mjs": case "cjs": return (await import("@codemirror/lang-javascript")).javascript({ jsx: ext === "jsx" });
    case "json": case "jsonc": return (await import("@codemirror/lang-json")).json();
    case "md": case "markdown": return (await import("@codemirror/lang-markdown")).markdown();
    case "css": return (await import("@codemirror/lang-css")).css();
    case "html": case "htm": return (await import("@codemirror/lang-html")).html();
    default: return undefined;
  }
}

export interface CodeEditorProps { path: string; initial: string; readOnly?: boolean; wrap?: boolean; onChange: (text: string) => void; onSave: () => void; onReady?: (v: EditorView) => void }
export function CodeEditor({ path, initial, readOnly, wrap, onChange, onSave, onReady }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null); const view = useRef<EditorView | undefined>(undefined); const wrapC = useRef(new Compartment()); const langC = useRef(new Compartment());
  const cb = useRef({ onChange, onSave }); cb.current = { onChange, onSave };
  useEffect(() => {
    const exts: Extension[] = [
      lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), indentOnInput(), bracketMatching(), highlightActiveLine(), highlightSelectionMatches(), syntaxHighlighting(lightOrDark), theme,
      keymap.of([{ key: "Mod-s", preventDefault: true, run: () => { cb.current.onSave(); return true; } }, indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      wrapC.current.of(wrap ? EditorView.lineWrapping : []), langC.current.of([]), placeholder("Empty file"),
      EditorView.updateListener.of((u) => { if (u.docChanged) cb.current.onChange(u.state.doc.toString()); }),
      EditorView.contentAttributes.of({ "aria-label": `Editing ${path}` }),
      ...(readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
    ];
    const v = new EditorView({ parent: host.current!, state: EditorState.create({ doc: initial, extensions: exts }) }); view.current = v; onReady?.(v);
    let live = true; void languageFor(path).then((l) => { if (live && l) v.dispatch({ effects: langC.current.reconfigure(l) }); });
    return () => { live = false; v.destroy(); view.current = undefined; };
    // The editor is created once per mount; a different file or a reload remounts it through `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { view.current?.dispatch({ effects: wrapC.current.reconfigure(wrap ? EditorView.lineWrapping : []) }); }, [wrap]);
  return <div className="cm-host" ref={host} data-testid="code-editor" />;
}
