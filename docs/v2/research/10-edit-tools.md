# Edit and write tools

17 December 2026. Research and a starting design. **Not fixed: to be optimised later.**

## How others do it

Read from source unless marked (docs).

| Harness | Format | When the old text does not match exactly |
|---|---|---|
| Claude Code (docs) | one string replacement, `replace_all` | fails. Newer models may edit an unread or changed file if the match is exact and unique, and are told it changed |
| [Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/tools/edit-diff.ts) | several replacements per call, matched against the original | normalises Unicode, quotes and trailing space |
| [Codex](https://github.com/openai/codex/blob/main/codex-rs/apply-patch/src/seek_sequence.rs) | `apply_patch` (V4A diff) constrained by a grammar | exact, then trailing space, then all leading and trailing space, then punctuation |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/tools/edit.ts) | string replacement | exact, flexible, regex, fuzzy; a second model can repair the call; rejects "rest unchanged" placeholders |
| [Cline](https://github.com/cline/cline/tree/main/sdk/packages/core/src/extensions/tools) | string replacement, or `apply_patch` for GPT and Codex models | normalises line endings only |
| [OpenHands](https://github.com/OpenHands/software-agent-sdk/blob/main/openhands-tools/openhands/tools/file_editor/editor.py) | view, create, replace, insert, undo | retries with surrounding space stripped |
| [SWE-agent](https://arxiv.org/html/2405.15793) | line-range edit | rejects edits that add syntax errors |

## What has been measured

| Finding | Source | Weight |
|---|---|---|
| Models do well on the format they were trained on. `patch` worked first time on GPT 5.5 and Opus 4.8, never on three others tried | [Pim author, 12 tasks](https://aaroncql.com/writings/harness-problem) | small study |
| String replacement was the most robust and was cheaper than hash-tagged lines (hashline was 8–38% dearer) | same | small study |
| Hashline beat `patch` by 15 points on average over 16 models; against string replacement the difference per model ran from about −8 to +11 | [Bölük](https://blog.can.ac/2026/02/12/the-harness-problem/) | the author's own tool |
| Search/replace is the strongest representation for larger models | [Diff-XYZ](https://arxiv.org/html/2510.12487) | tests diff handling, not agents |
| Under file drift, line numbers misapplied silently in 99% of cases; exact and whitespace-normalised matching never did; similarity matching did in 39% of multi-part edits | [verification study](https://arxiv.org/html/2609.11957) | one preprint |
| Rejecting edits that break syntax: 15.0% → 18.0% of SWE-bench Lite solved | [SWE-agent](https://arxiv.org/html/2405.15793) | 2024 model |
| Unified diffs cut lazy "code goes here" output for GPT-4 Turbo (20 → 61 on that test) | [Aider](https://aider.chat/docs/unified-diffs.html) | old model |

**Reading:** there is no best format. The dependable choices are string replacement by default, the
native format where a model was trained on one, and matching that refuses rather than guesses.

## Proposed design

### `edit`

Input: `path` and a list of `{old, new, all?}`. All apply or none; each matches the original file;
overlaps are rejected.

Matching, stopping at the first tier that gives exactly one match:

1. exact;
2. line endings and byte-order mark;
3. trailing spaces and look-alike punctuation;
4. a consistent indentation shift, with `new` shifted the same way (our own addition, to be tested).

No similarity matching. Any tier above 1 is reported to the model and recorded.

**Failures that teach:**

| Case | Reply |
|---|---|
| not found | the closest region, with line numbers and what differs |
| several matches | the line number of each |
| already applied | says so, so the model does not retry |
| `new` contains "... rest unchanged ..." | rejected, unless `old` had it too |
| adds a syntax error to a file that parsed | rejected, with the error |

**Success** returns the changed lines with a little context, so no re-read is needed.

**Stale files:** v1 refused if the file had changed since it was read. Proposal: apply when the
match is exact and unique, and say the file changed; refuse at any looser tier.

### `write`

For new files and full rewrites. Overwriting needs a full, current read. Same placeholder and
syntax checks. The result states lines added and removed, so a large accidental deletion shows.

### Both

Keep line endings, byte-order mark, file mode and symlinks. Write to a temporary file and rename.
Queue writes to the same file. Snapshot first. Record the arguments, tier, outcome and diff.

### Per-model format

The edit tool is an extension with two variants: `edit` (default) and `apply_patch` for models
trained on V4A. Chosen at session start, since the tool list is fixed for a session.

## Ideas to try

| Idea | Why | Risk |
|---|---|---|
| **Choose the format from our own traces** | every attempt is recorded, so we can measure first-try success per model and suggest a change | needs volume |
| Hash-tagged lines as a third variant | may help weaker models and many small edits | costs input tokens |
| Edit a named function or class | [CodeStruct](https://arxiv.org/html/2604.05407v3) reports fewer steps and errors | needs parsers; ambiguous names can hit the wrong one |
| Cheap model repairs a failed call | saves a main-model retry | a hidden call that can change intent |

Not proposed: a separate "fast apply" model. Accuracy figures are mostly from vendors and it adds a
second model to every edit.

## How to decide

A small editing benchmark of our own, after the core loop exists: single and multiple edits,
indentation-heavy Python, repeated blocks, large files, and files changed underneath. Run each
variant on at least one Claude, one GPT and one open model. Measure:

1. **edits applied in the wrong place** (must be zero);
2. first-try apply rate and retries;
3. tokens and cost per completed task;
4. task pass rate.

It is separate from the publish benchmarks and can be tuned against freely.
