// Small line icons (16px, currentColor). Buttons that use them carry an aria-label and a tooltip: an icon alone is never the only name.
import type { ReactNode } from "react";
const I = ({ children, size = 16 }: { children: ReactNode; size?: number }) => <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
export const IconPanel = () => <I><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" /><path d="M10 2.8v10.4" /></I>;
export const IconExpand = () => <I><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-4.2 4.2M2.5 13.5l4.2-4.2" /></I>;
export const IconCollapse = () => <I><path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5l4-4M6.5 9.5l-4 4" /></I>;
export const IconChanges = () => <I><path d="M5 2.5v7M5 9.5a1.8 1.8 0 100 3.6 1.8 1.8 0 000-3.6zM11 13.5v-7M11 6.5a1.8 1.8 0 100-3.6 1.8 1.8 0 000 3.6z" /></I>;
export const IconFiles = () => <I><path d="M3 2.5h6l3.5 3.5v7.5H3z" /><path d="M9 2.5V6h3.5" /></I>;
export const IconTerminal = () => <I><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" /><path d="M4.8 6.2l2 1.8-2 1.8M8.6 10h2.6" /></I>;
export const IconMemory = () => <I><path d="M8 13.5c-3 0-5-1.6-5-3.7 0-1 .5-1.8 1.3-2.4C4.1 6 5 4.4 6.7 3.9 7.4 2.9 8.6 2.5 9.8 3c1.4.5 2.2 1.7 2.1 3 .7.6 1.1 1.4 1.1 2.2 0 1.9-1.8 3.3-4 3.3zM8 4.5v8" /></I>;
export const IconPR = () => <I><circle cx="4.5" cy="3.8" r="1.6" /><circle cx="4.5" cy="12.2" r="1.6" /><circle cx="11.5" cy="12.2" r="1.6" /><path d="M4.5 5.4v5.2M11.5 10.6V6.5a2 2 0 00-2-2H8M9.4 3l-1.6 1.5L9.4 6" /></I>;
export const IconPlus = () => <I><path d="M8 3v10M3 8h10" /></I>;
export const IconClose = () => <I><path d="M4 4l8 8M12 4l-8 8" /></I>;
export const IconStop = () => <I><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" /></I>;
export const IconSave = () => <I><path d="M3 2.5h8l2 2v9H3z" /><path d="M5.5 2.5v3.5h4V2.5M5.5 13.5v-4h5v4" /></I>;
export const IconWrap = () => <I><path d="M2.5 4h11M2.5 8h8a2 2 0 010 4H8.5M10 10.5L8.5 12 10 13.5M2.5 12h3" /></I>;
export const IconUndo = () => <I><path d="M5.5 3.5L2.5 6.5l3 3M2.5 6.5h6.5a3.5 3.5 0 010 7H7" /></I>;
export const IconCopy = () => <I><rect x="5.5" y="5.5" width="8" height="8" rx="1.6" /><path d="M10.5 5.5v-1a2 2 0 00-2-2h-4a2 2 0 00-2 2v4a2 2 0 002 2h1" /></I>;
export const IconChevron = () => <I size={10}><path d="M6 3l5 5-5 5" /></I>;
