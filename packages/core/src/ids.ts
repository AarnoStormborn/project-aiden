import { randomBytes } from "node:crypto";

/** Sortable id: 48-bit millisecond timestamp then 40 random bits, hex. Sorts by creation time. */
export function newId(now: number = Date.now()): string {
  return now.toString(16).padStart(12, "0") + randomBytes(5).toString("hex");
}
