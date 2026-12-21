import { useState } from "react";

/** A small copy button for code and tool text. Always visible, since hover-only controls are out of reach of the keyboard. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="copy" aria-label={label} title={label} onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); }).catch(() => {}); }}>{done ? "Copied" : "Copy"}</button>;
}
