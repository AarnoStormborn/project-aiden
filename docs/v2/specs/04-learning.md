# Spec 04: continual learning

Status: **starting point, agreed 18 December 2026; open ground for experiments (see end).** Evidence: [learning research](../research/09-learning-loop.md),
[persistent agents](../research/05-persistent-agents.md), [Prime and RLM](../research/04-prime-rlm.md).
v1 has no learning code, so all of this is new.

## 1. What the evidence says

| Finding | Consequence here |
|---|---|
| Self-written skills scored 8–12 points worse than none in SkillsBench; curated ones about +18 to +25. (Those were written before solving, not distilled from traces.) | model output is a **proposal**, never active |
| LLM-written context files: no gain, about 20% more cost | hard token budget; no auto-generated overviews |
| Repeated LLM consolidation can end worse than no memory | no unattended rewriting; raw traces are the source |
| Memory files are a lasting injection channel | the harness computes taint; approval for anything that persists |
| About 293 sessions per arm to detect a 30% → 20% correction rate | no "helpfulness %" for one user |
| v1's gate passes a change that is truly 10 points worse about 48% of the time on 6 tasks | three verdicts, not pass/fail |
| Letting the agent search its own full log helped more than other memory additions (PRO-LONG) | ship `traces.query` early |

Figures were read from abstracts and summaries; re-check before quoting outside this project.

## 2. Three objects

| Object | Changes behaviour | Made by | Purpose |
|---|---|---|---|
| Annotation | no | you | cheap judgement on a step: good, bad, note, tags |
| Learning | yes | you or the model | a claim or procedure used in later sessions |
| Case | no | derived from a trace | a replayable test for measuring a learning |

Changes to code or tools are not learnings.

## 3. Learning

| Field | Values |
|---|---|
| kind | `rule` (behaviour), `fact` (may go stale), `skill` (a `SKILL.md` folder), `check` (command plus expected result) |
| scope | `session`, `project`, `user` |
| trigger | always, file globs, tool prefix, error pattern, description |
| origin | user, user-edited, model, imported |
| taint | trusted, tool output, external — computed from the evidence, never declared |
| evidence | session and record ids, a short redacted excerpt, hash |
| expected | one observable difference next time |
| version, status, evidence level | below |

Prefer a `check` over prose whenever the lesson can be verified.

Stored under the data directory, outside the project, as an append-only ledger with immutable
versions. A learning or skill found **inside a repository** counts as imported: external taint,
approval on first use and whenever it changes.

```
proposed ─approve─► active ─unused / review date / model changed─► stale ─► retired
   │                  │
   ├─reject─► remembered, blocks re-proposal      harm flagged ─► suspended
   └─30 days─► expired                 edited outside Aiden ─► quarantined
```

| Level | Meaning | What the UI may say |
|---|---|---|
| E0 | model-proposed | "proposed" |
| E1 | you wrote or approved it | "approved" |
| E2 | replayed on its own case | "fixed this case 4/5 vs 1/5" |
| E3 | suite run, no harm seen | "no harm detected (n=…)" |
| E4 | paired suite shows benefit | "improves (n=…)" |

## 4. Two ways in

**You (build first).** Select steps in the trace, "Learn from this", choose kind, scope, trigger and
expected result, optionally ask the model to draft the wording. Saving activates it. Tags on
annotations group recurring mistakes.

**The model (later, off until measured).** Do not reflect on every turn. Trigger on signals the
harness sees for free: you correct it or mark thumbs-down; you deny an approval; an error repeats
and then a different command works; a check goes from failing to passing after a change of
approach; you revert what it wrote. It runs when idle, may answer "nothing", proposes at most a few
per session into a short queue, and cannot write to the store.

## 5. Gates

lint and secret scan → evidence exists and matches → screen for instructions to fetch, send data,
skip approvals or edit hooks (a heuristic, not a boundary) → **your approval** → optional replay or
suite run.

**The permission system never reads learnings.** No learning can allow a command, host or path.

## 6. Loading

- The base prompt is immutable. Learnings are a separate block, assembled at session start and
  frozen. One approved mid-session arrives as a message.
- Proposed budgets: 1,500 tokens for rules and facts, 2,000 for skill descriptions, at most 3 skill
  bodies per task. Anything dropped is recorded.
- Deterministic selection first; error-pattern learnings appear next to the matching error. No
  embeddings.
- Each item carries its id so the evidence can be opened. The block says the notes may be stale and
  that your instructions and the repository take precedence.
- Every session records which learning versions were loaded and a hash of the set.

Rollback is a ledger entry. Affected sessions are exactly those that recorded the version. It does
not undo file changes made while the learning was active. One switch runs with none.

## 7. Measuring

| Tier | When | Can claim |
|---|---|---|
| Exposure | always | where it was used. Never that it helped |
| Case replay | on demand, 5 runs with and 5 without | it changes behaviour on the case it came from |
| Paired suite | on demand, before shipping as a default | benefit, harm, or **no evidence either way** |

Harm on weak evidence suspends; promotion needs strong evidence. Results are per model.

## 8. Later (phase 2: as code extensions, or built in)

| Feature | Needs from the core (build the seam now) |
|---|---|
| Trace mining: cheap screen of skeletons, deep look at flagged ones, issues with evidence | `traces.query`, `model.complete` with metering |
| Consolidation as a diff of proposals, each approved | ledger API, idle hook |
| Harness-change proposals behind a held-out eval | headless child run with a pinned config |
| Subagents | `agents.spawn` with budgets and accounting |
| RLM-style persistent kernel, opt-in | tool lifecycle, nested spans. Conflicts with the write gate; sandbox first |

## First release (agreed 18 December 2026)

1. Default scope of a new learning: **this project**, with "all my projects" as an option.
2. Kinds: **rules, facts and skills**. `check` (command plus expected result) comes with re-run.
3. Deleting a session keeps its learnings, with a short hidden excerpt of the evidence. "Delete
   everything from this session" also removes the excerpt.
4. A tool for Aiden to search past sessions: **later**; project only and read only, because old
   sessions can carry untrusted text.
5. Sharing with a team: **later**, as an export to a skill folder in the repository.
6. Model-proposed learnings: still deferred (D4), off until measured.
7. The first release claims only where a learning was used, never that it helped.

## Left open on purpose

This is the area with the most to learn by trying. Keep the pieces separable so they can change:
which signals trigger a proposal, how selection and budgets work, kinds beyond the first three, how
evidence levels are shown, and what a fair measurement looks like at one user's volume.
