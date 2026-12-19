// Fixed-row windowing: only the rows in view (plus a margin) exist in the DOM, so a 10,000-record trace opens at once
// (spec 03 quality bar: open a 10,000-event session in under a second; spike S2).
import { useEffect, useRef, useState, type ReactNode } from "react";

export function VirtualList({ count, rowHeight, render, height, scrollTo, overscan = 8 }: { count: number; rowHeight: number; render: (i: number) => ReactNode; height: number; scrollTo?: number | undefined; overscan?: number }) {
  const ref = useRef<HTMLDivElement>(null); const [top, setTop] = useState(0);
  useEffect(() => { if (scrollTo === undefined || !ref.current) return; const el = ref.current; const y = scrollTo * rowHeight; if (y < el.scrollTop || y + rowHeight > el.scrollTop + height) el.scrollTop = Math.max(0, y - height / 2); }, [scrollTo, rowHeight, height]);
  const first = Math.max(0, Math.floor(top / rowHeight) - overscan), last = Math.min(count, Math.ceil((top + height) / rowHeight) + overscan);
  const rows: ReactNode[] = []; for (let i = first; i < last; i++) rows.push(<div key={i} style={{ position: "absolute", top: i * rowHeight, height: rowHeight, left: 0, right: 0 }}>{render(i)}</div>);
  return <div ref={ref} className="vlist" data-testid="vlist" style={{ height, overflow: "auto", position: "relative" }} onScroll={(e) => setTop((e.target as HTMLDivElement).scrollTop)}><div style={{ height: count * rowHeight, position: "relative" }}>{rows}</div></div>;
}
