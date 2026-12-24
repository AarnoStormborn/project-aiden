// Chat naming (the sidebar title). A small model reads the first message and writes a short title; which model is the
// person's choice (global setting `titleModel`). With no choice ("Auto") the cheapest model of the session's own provider
// is used, because that is the key the person has already set up and the one a "subscription" means here.
import type { ModelInfo, Transport } from "./transport.ts";

export interface TitleModel { provider: string; model: string }
export interface TitlePick extends TitleModel { auto: boolean }

/** Price used to rank models: input plus output dollars per million tokens. A title is a few hundred tokens in and about ten out, so the sum is a fair proxy. */
const priceOf = (m: ModelInfo) => (m.inputPerMTok ?? 0) + (m.outputPerMTok ?? 0);

/**
 * The cheapest model that is not free. Free entries are skipped (free tiers rate limit and a missing price is not a zero price).
 * Models that reason come last: a title budget of a few tokens can be spent on thinking and leave nothing to show.
 */
export function cheapestModel(models: ModelInfo[]): ModelInfo | undefined {
  return models.filter((m) => priceOf(m) > 0)
    .sort((a, b) => Number(!!a.reasoning) - Number(!!b.reasoning) || priceOf(a) - priceOf(b) || a.id.localeCompare(b.id))[0];
}

/** The chosen model, or the cheapest of the session's provider; the session's own model when the catalog has no prices to rank. */
export function pickTitleModel(chosen: TitleModel | undefined, session: TitleModel, sessionProviderModels: ModelInfo[]): TitlePick {
  if (chosen) return { ...chosen, auto: false };
  const c = cheapestModel(sessionProviderModels);
  return { provider: session.provider, model: c?.id ?? session.model, auto: true };
}

const SYSTEM = "You name chat sessions for a coding agent. Reply with a title only: 3 to 6 words, no quotes, no trailing punctuation, in the language of the request. Name the task, not the greeting.";
/** Long first messages are cut: the title needs the gist, and a pasted log should not be paid for twice. 1500 characters is a guess that covers an ordinary request. */
export const TITLE_INPUT_CAP = 1500;
export const TITLE_MAX_CHARS = 60;

/** First line, quotes and a trailing full stop removed, one space between words, cut at a word boundary near the cap. */
export function cleanTitle(raw: string): string {
  let t = (raw.split("\n").map((l) => l.trim()).find(Boolean) ?? "").replace(/^(title|name)\s*:\s*/i, "").replace(/^["'`“”‘’*#\s]+|["'`“”‘’*\s]+$/g, "").replace(/[.。]+$/, "").replace(/\s+/g, " ").trim();
  if (t.length > TITLE_MAX_CHARS) { t = t.slice(0, TITLE_MAX_CHARS); const i = t.lastIndexOf(" "); if (i > 20) t = t.slice(0, i); t = t.replace(/[\s,;:]+$/, "") + "…"; }
  return t;
}

export interface TitleResult { title?: string; cost: number; error?: string }
/** One small request. Errors come back as a value so a failed name never touches the session. */
export async function nameSession(t: Transport, pick: TitleModel, firstInput: string, firstReply: string | undefined, signal?: AbortSignal): Promise<TitleResult> {
  const cut = (s: string) => (s.length > TITLE_INPUT_CAP ? s.slice(0, TITLE_INPUT_CAP) + " […]" : s);
  const content = `User request:\n${cut(firstInput)}${firstReply ? `\n\nAgent reply (start):\n${cut(firstReply).slice(0, 500)}` : ""}\n\nTitle:`;
  try {
    const msg = await t.call({ provider: pick.provider, model: pick.model, system: SYSTEM, messages: [{ role: "user", content, timestamp: Date.now() }], tools: [], maxTokens: 48, thinking: "off", ...(signal ? { signal } : {}) });
    const cost = msg.usage?.cost?.total ?? 0;
    if (msg.stopReason === "error") return { cost, error: msg.errorMessage ?? "the request failed" };
    const text = msg.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("");
    const title = cleanTitle(text);
    return title ? { title, cost } : { cost, error: "the model returned no text" };
  } catch (e) { return { cost: 0, error: (e as Error).message }; }
}
