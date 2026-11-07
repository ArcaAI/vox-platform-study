# BUG-063: My DNA Writing Style - truncated style text, syntax leak, wrong abbreviation frequency, missing layout tokens

| Field | Value |
|---|---|
| Status | Completed (closed 2026-11-07 by the owner after cluster QA on `dev-734675c8`) |
| Type | bugfix (truncation and syntax leak), plus a feature gap (layout tokens) and a model-quality item |
| Source | https://github.com/ArcaAI/project-hope/issues/63 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | Medium. The persisted style text is injected into note generation prompts, so malformed text degrades output; no data loss |
| Related | BUG-059 (same screen), BUG-031 (DNA report content), TASK-974 (hidden analyst agent), TASK-1034 (weekly regeneration and prompt rules), TASK-551 (DNA redaction), TASK-700 (DNA PHI containment), TASK-435 (screen), TASK-968 (reasoning off), TASK-991 |

## Requirement Analysis
Environment: Windows 11, Web Admin Console, Playground > My DNA Writing Style. Deterministic across personas.

Steps: sign in; Playground > My DNA Writing Style; paste sample clinical notes for a persona (V1 Tabular, V2 Narrative, V3 Executive); **Generate my style**; wait; read **Report style text** under the active version.

Expected: layout tokens detected (Markdown tables, inline slash labs); abbreviation frequency low/none for notes with no abbreviations; complete, well-formed text.
Actual: Markdown table and slash notation not captured; `Abbreviation frequency: high` on narrative text with zero abbreviations; text cut mid-sentence with a stray "(".

Screenshots: https://github.com/user-attachments/assets/696deecc-1beb-491f-82d1-b6fc00816a46 , https://github.com/user-attachments/assets/4d681e92-ebfe-4a53-8a7b-2174b756ff11 , https://github.com/user-attachments/assets/ae1bd75d-3747-4fb8-bf31-9a8adfdec29e . No comments.

Validation matrix from the issue:
| Persona | Input | Actual | Expected | Defect |
|---|---|---|---|---|
| V1 Tabular | serial labs in Markdown table, shorthand | SOAP flow found, lab table rule missed; "Abbreviation frequency: high" | `Lab Representation: Markdown Table` | Missing layout token |
| V2 Narrative | continuous paragraphs, 0% abbreviations | `Abbreviation frequency: high`; "...followed by a." | low/none, clean termination | False positive and truncation |
| V3 Executive | problem-based SOAP, telegraphic bullets, inline slash labs `X/Y/Z` | high abbreviations, slash format missed, "...trends (. Abbreviation..." | `Lab Representation: Inline Slash Notation`, clean syntax | Missing layout token and parser bug |

Actual outputs (all three begin "Sentence structure: mixed. Verbosity: moderate. Lists vs narrative: ...", end "Abbreviation frequency: high. Tone: formal."):
- V2 section order: "Clinical Note -> Physical Exam/Labs -> Care Coordination & Plan (or vice versa depending on the note's primary focus, but generally structured clinical flow). Focus is on presenting data followed by a."
- V3 section order: "structured (Vitals -> Symptoms/Review -> Labs -> Assessment/Plan). Uses clear headings for A/P sections with numbered lists within them. Data presentation is highly condensed, using arrows or trends (."

## Current State Evaluation
- **Truncation is exactly 200 characters.** I measured the `sectionOrderPreference` values quoted in the issue for V1/V2/V3 as 200, 200 and 200 characters (V2 and V3 excerpts above; V1 value measured the same way). The seeded output schema declares `sectionOrderPreference: { type: 'string', maxLength: 200, description: 'Comma-separated section HEADINGS only ... never a sentence' }` (`packages/database/src/prisma/db_main/seed/07-prompt-template.ts:142-147`), and the hidden agent `dna-writing-style-analyst` carries the same schema (`packages/database/src/prisma/db_main/seed/25-agents.ts:1203-1226`). The model ignores "headings only", writes sentences, and the constrained decoder (`response_format: json_schema, strict: true`, `dna-writing-style.processor.ts:922`) stops at `maxLength`, cutting mid-word/sentence.
- **The "(." syntax leak is the renderer.** `buildStyleTextFromSchema` (`dna-writing-style.processor.ts:1181-1210`) emits `Preferred section order: ${value}.`, so a value cut at "(" becomes "(." and "followed by a" becomes "followed by a.". `conformsToSchema` (`:1166-1170`) accepts a value of exactly 200 chars, so no guard sees the cut.
- **The schema has no field for layout tokens.** `DNA_OUTPUT_SCHEMA` (`07-prompt-template.ts:134-166`) has only sentenceStructure, verbosity, listVsNarrative, sectionOrderPreference, abbreviationFrequency, toneFormality, confidenceScores, with `additionalProperties: false`; no "Lab Representation" property exists, and `buildStyleTextFromSchema` renders only those fields. The expected tokens (`Lab Representation: Markdown Table` / `Inline Slash Notation`) therefore cannot be produced today; this is a feature gap, not a regression. The matrix's "Expected Output" names tokens that do not exist in the contract (unverified whether another path was intended; check TASK-1034 prompt rules).
- **Abbreviation frequency** is a closed enum `low|medium|high` chosen by the model (`07-prompt-template.ts:148`); the renderer falls back to "medium" only when absent (`:1196`). The analyst model is `lms-gemma-4-e2b-it-qat` (a small local model), temperature 0, maxTokens 2048, reasoning off (`25-agents.ts:1213-1220`). All three outputs saying "high" and "mixed/moderate/formal" suggests weak discrimination or a default-ish answer; unverified without the raw model JSON. No deterministic pre-computation of abbreviation density exists in the processor (unverified; grep found no such code).
- The 200 cap exists for PHI containment (TASK-700): a free-text field is the single smuggling channel, so any fix must keep that guarantee.

## Root Cause
1. Truncation + leak: confidence high. The model writes sentences into a 200-char "headings only" field; the decoder cuts at maxLength; the renderer appends a period and does not validate that the value is a heading list.
2. Missing tokens: confidence high - the contract has no such field.
3. Abbreviation false positive: hypothesis, confidence low-medium - small model plus an LLM-judged enum; needs the raw JSON and sample notes (do not paste PHI into the hub).

## Implementation Plan
TDD tests first (`packages/applications`, `dna-writing-style.processor` tests; mirror `.phi-containment.test.ts`):
1. A `sectionOrderPreference` of exactly 200 chars ending mid-phrase, or containing a sentence (". " / "(" unbalanced), is rejected or normalised to a comma-separated heading list; the rendered text never ends in "(." or a dangling article. Decide reject-and-retry vs deterministic normalisation (OD-1).
2. Balanced-delimiter / heading-list validator in `conformsToSchema` or a post-step; PHI guard tests still pass.
3. If OD-2 = add layout tokens: schema gains closed enums (e.g. `labRepresentation: table|inline_slash|prose|none`, name TBD) and the renderer prints them; processor test with a stubbed model response; seed/agent/template schema parity test.
4. Deterministic abbreviation-density hint (OD-3) computed from the corpus (a ratio of known-abbreviation tokens from a configurable list, per rule 09 no literal taxonomy) and passed to the model, or used to override the enum; test: a corpus with zero abbreviations yields `low`.
5. Console: no change expected; a component test only if the schema adds fields shown in the timeline.
File order: seed schema (`07-prompt-template.ts`, `25-agents.ts`; a prompt/agent change reaches tenants through promote-to-system or reference-set sync, check TASK-974) -> processor validator/renderer -> tests -> optional console.
Verification: `pnpm --filter @arcaai/applications test -- dna-writing-style`, `pnpm --filter @arcaai/database test -- seed`, `pnpm --filter @arcaai/applications build`, lint, then a live generate on the three personas.

## Risks / Open Questions (owner)
- OD-1: raise `maxLength`, add a prompt rule "headings only, comma separated", or validate/normalise? Raising the cap widens the PHI channel (TASK-700); prefer validation plus a stricter pattern.
- OD-2: are layout tokens (Markdown table, inline slash) in scope? It changes the DNA contract consumed by note generation (TASK-1034 injects style and rules into prompts) and needs a schema version note.
- OD-3: model choice for the hidden analyst (platform-admin config) vs deterministic features.
- Existing stored reports with truncated text will not self-heal; regeneration (weekly job) refreshes them; no backfill unless asked.

## Decisions (orchestrator under owner delegation, 2026-10-31)
- OD-1: keep the `maxLength: 200` cap (PHI channel, TASK-700). Validate and normalise in the processor; add a "headings only, comma separated" rule to the `DNA_ANALYSIS` seed prompt.
- OD-2: layout tokens (Markdown table, inline slash) OUT of scope: they would change the DNA contract consumed by note generation.
- OD-3: keep the current analyst model; no deterministic abbreviation feature in this ticket (abbreviation false positives remain a model-quality item).

## Implementation Summary
- `dna-writing-style.processor.ts`: new `normaliseSectionOrder`, run before `conformsToSchema`. Drops parenthetical asides and unbalanced `(` tails, cuts at the first sentence end, turns arrows into commas, strips markup characters, keeps only heading-shaped segments (any-script letter first, <= 5 words, case kept), dedupes. No usable heading => the field is stored as '' (line omitted from the rendered text); the report is never rejected for it (review fix 2026-10-31). A value over `maxLength` is untouched so the existing hard-fail holds. The repaired `reportData` is what the existing path encrypts, so `reportData`/`styleText` are re-encrypted unchanged.
- `07-prompt-template.ts`: `DNA_ANALYSIS_CONTENT_V3` gains the headings-only rule. `25-agents.ts` imports this constant as the analyst `instruction.systemPrompt` and its `outputSchema` is the shared `DNA_OUTPUT_SCHEMA`, so the analyst agent picks the rule up with NO edit to `25-agents.ts`. Reaches existing tenants via reseed / reference-set sync / promote-to-system.
- Proposed `25-agents.ts` diff: none required.
- Tests: `dna-writing-style.processor.section-order.bug063.test.ts` (5 cases). RED: 5 failed (e.g. `expected '**Subjective**, `Objective`, | Assessment |, # Plan' to be 'Subjective, Objective, Assessment, Plan'`). GREEN: `src/services/dna-writing-style` 28 files / 402 tests, `.phi-containment` included.
- Existing stored truncated reports do not self-heal; weekly regeneration refreshes them. No backfill.

## Re-investigation 2026-11-06 (read-only, no code changed)
Why: issue #63 is still open while this ticket says Completed. The 2026-10-31 work fixed only part of symptom 3; OD-2 and OD-3 deferred symptoms 1 and 2. The owner should decide whether Status stays Completed. Line numbers below are `dev-2.3` today; the `processor.ts` numbers in Current State Evaluation are older.

Path: screen splits pasted text on blank lines into `textSamples` (`my-dna-style-screen.tsx:28,98-100`) -> job -> joined corpus (`dna-writing-style.processor.ts:272`) -> 100k char cap (`:349`) -> full redaction (`:363`) -> analyst or tenant template (`:372-383`) -> `apps/text` `/generate` (`:914-956`) -> `normaliseSectionOrder` (`:473`) -> `conformsToSchema` (`:474`) -> `buildStyleTextFromSchema` (`:483`, `:1257`).

### Symptom 1: missed structural tokens (Markdown table, inline slash labs)
- **Root cause, confirmed in code: the contract cannot express them.** `DNA_OUTPUT_SCHEMA` has no lab or layout property and is closed (`07-prompt-template.ts:134-166`); the prompt never asks about data layout; the renderer prints six fixed fields (`processor.ts:1267-1274`). No prompt or model change alone can produce the token. OD-2 deferred this, so it is unfixed.
- Not caused by input loss, by code reading: nothing strips `|` or `/` before the model. Whether redaction alters table rows or `X/Y/Z` values is unverified (suspected low).
- **Proposed fix:** add a closed enum such as `labRepresentation: table | inline_slash | prose | none`, add one prompt line, render it. An enum adds no PHI channel. Better still, derive it deterministically from the corpus before redaction (table rows and slash patterns are countable), because a small model may misjudge it just as it does abbreviations.
- Layers: seed schema and prompt (`07-prompt-template.ts`; `25-agents.ts` inherits), processor renderer, tests. Risk flags: contract consumed by note generation; prompt/schema rollout to the SYSTEM agent. A tenant `DNA_ANALYSIS` template keeps its own schema and would not get the field.

### Symptom 2: abbreviation frequency misclassified
- **Root cause, suspected (medium): an undefined LLM judgement on a small model.** Confirmed facts: the value is purely model-chosen from `low|medium|high` (`07-prompt-template.ts:148`); neither prompt nor schema defines thresholds; no code measures abbreviations (`processor.ts` has no such step); the analyst is `lms-gemma-4-e2b-it-qat`, temperature 0, reasoning off (`25-agents.ts:1213-1229`). Temperature 0 explains why it is repeatable. All three personas returned the same `mixed / moderate / high / formal`, while `listVsNarrative` did vary, which points to a default-like answer on this field.
- Ruled out: the renderer fallback, which is `medium`, not `high` (`processor.ts:1264`).
- Not yet excluded: `[REDACTED]` masks or short-form lab values biasing the model. Needs the raw model JSON on a synthetic corpus.
- Scope note: only V2 is a clear false positive. V1 is described as "standard shorthand" and V3 as telegraphic, so `high` may be correct there; the issue does not say they should be lower.
- **Proposed fix:** compute abbreviation density in the processor before redaction and let it decide the enum (or at minimum pass it as a hint), with the abbreviation list and thresholds in `db-config`/`global-kv`, not literals. Cheaper first step: add a rubric to the prompt and measure on the three personas. Changing the model is a platform-admin config change, and the same measurement would justify it.
- Layers: processor, config tier, tests. Risk flags: config tier; PHI (the counter must emit only the enum).

### Symptom 3: truncation and syntax leak
- **Root cause, confirmed by measurement: the 200 character `maxLength`.** All three issue values measure exactly 200, and the renderer's "." produces "(." (`processor.ts:1271`). This is not `max_tokens` or JSON parsing: the agent allows 2048 tokens, later fields (`abbreviationFrequency`, `toneFormality`) still arrived, and a token cut-off would have failed `JSON.parse` (`:460`). That the engine's constrained decoder is what applied the cap is inferred, not observed.
- **Partly fixed by `6b7f68f54`, with a remaining defect.** A copy of the normaliser run on the issue values (`processor.ts:1175-1205`):
  - V1 -> `Subjective, Objective, Trend Commentary, Assessment, Plan` (good)
  - V2 -> `Clinical Note, Physical Exam/Labs, Care Coordination & Plan` (good)
  - V3 -> `structured` (**wrong**: the real order was inside the parentheses, which are deleted, so the output is `Preferred section order: structured.`)
- Also remaining: a clean heading list cut at the cap keeps its partial last heading (`Follow-up Instr`); the code comment admits this (`:1165`). The cut only reaches the renderer in that case, because sentence tails are removed first.
- **Proposed fix:** when text before the first "(" is not a heading list but the parentheses hold an arrow or comma list, use the contents. Drop the last segment only when the value length equals `maxLength` (the 2026-10-31 review removed a cap-based drop as undecidable; at exactly the cap, losing one heading is the safer error, an owner call). Keep the 200 cap (TASK-700).
- Layers: processor and its test only. Risk flag: PHI containment; parenthetical contents must pass the same heading filter.

### Confirmed versus not verified
- Confirmed: schema, prompt, renderer and normaliser behaviour from code; the 200 character measurement; V1-V3 normaliser output (from a copy of the code, not the running service).
- Not verified: a live regenerate on the three personas (the issue was filed 2026-10-13, before the fix); raw model JSON; whether dev runs `6b7f68f54` or later; whether the dev SYSTEM agent row carries the new prompt (it needs reseed or promote-to-system); any tenant `DNA_ANALYSIS` override on the tester's tenant, which would win over the agent prompt and may hold an older schema. Loki for "DNA analysis returned an unparseable" over 7 days returned nothing, with namespace selector `.*hope.*`; this is weak evidence since the selector was not validated. Issue screenshots were not opened.

### Open questions (owner)
- OQ-1: reopen OD-2? The reporter's expected result cannot be met without it.
- OQ-2: reopen OD-3, with deterministic density, or a prompt rubric first?
- OQ-3: are V1 and V3 `high` acceptable, so the acceptance test is V2 only?
- OQ-4: at exactly the cap, drop the last heading?
- OQ-5: keep this ticket Completed and open a follow-up, or move it back to In Progress?

### Decisions, second pass (owner approved in chat, 2026-11-06; supersede OD-2 and OD-3 of 2026-10-31)
- OD-4 (OQ-1): add `labRepresentation` as a closed enum; the rendered text uses the wording `Lab Representation: Markdown Table` / `Inline Slash Notation`.
- OD-5 (OQ-2): measure abbreviation density and lab layout in code, before redaction, outputting only enum values. Word list and thresholds live in the config tier, not literals. Code-derived values render regardless of a tenant template's schema.
- OD-6 (OQ-3): acceptance is V2 = `low`; V1 and V3 follow the measured density, to be confirmed with the reporter.
- OD-7 (OQ-4): a value exactly at `maxLength` drops its last heading. Accepted cost: a complete list of exactly that length loses one heading.
- OD-8: order is baseline check, normaliser fix, deterministic features (Major gates), then rollout with a one-off regeneration of affected reports. Comparing a stronger analyst model comes after the persona fixture exists.

## Baseline 2026-11-06 (OD-8 step 1, read-only, no cluster change)
| Check | Result | Evidence |
|---|---|---|
| Commit dev runs | `d3816bf1c` | Argo `hope-v2-dev` history id 308 = deployment revision `bb96eca`, "promote(dev): dev-d3816bf1 from pipeline #1093", deployed 2026-11-05T16:20:32Z. Argo reports OutOfSync/Missing at app level; per-Deployment images were not read |
| 2026-10-31 fix in that build | Yes | `6b7f68f54` is an ancestor of `d3816bf1c`. So the `structured` V3 defect is live on dev |
| SYSTEM `dna-writing-style-analyst` has the headings-only prompt | **NOT RUN** | No read path: Rancher MCP `Unauthorized`, kube context is local orbstack only, Postgres MCP `ECONNREFUSED`, Grafana has no SQL datasource |
| Tenant `DNA_ANALYSIS` template on the tester's tenant | **NOT RUN** | Same reason; the tester's tenant id is also not known from the issue |
| Live regenerate on V1/V2/V3 | **NOT RUN** | No dev login or synthetic notes in this session; it would also create reports, which is a cluster data change |

Issue values re-measured from the issue text: V1, V2, V3 are 200, 200 and 200 characters.

## Implementation Summary, second pass
### Step 2: normaliser (OD-7), done
- `stripSectionOrderSyntax` now uses a list held in the first parentheses when the text before them holds no list separator and the parentheses do (arrow, comma, semicolon). Contents go through the same heading filter, so a digit-first or over-5-word segment is dropped. Otherwise behaviour is unchanged. It also reports `reachesEnd`.
- `normaliseSectionOrder` drops the last raw segment when `raw.length === maxLength` and `reachesEnd`. It drops from raw segments, before the heading filter, so an over-long cut clause does not cost the heading before it. The 200 cap is unchanged.
- **Reading of OD-7, for the owner to confirm:** the drop applies only when the list runs to the end of the value. All three issue values are exactly 200, so a drop on every value at the cap would lose `Assessment/Plan` from V3, which the task requires to be kept, and `Plan` from V1. When a sentence or parenthesis tail was removed, the cap cut that tail and not the list.
- Test changed on purpose: `keeps every heading of a clean list that is exactly 200 characters long` is now `drops the last heading ...`, because OD-7 reverses that 2026-10-31 expectation.
- Result on the issue values: V1 `Subjective, Objective, Trend Commentary, Assessment, Plan`; V2 `Clinical Note, Physical Exam/Labs, Care Coordination & Plan`; V3 `Vitals, Symptoms/Review, Labs, Assessment/Plan`.

- Evidence. RED (5 failed, 13 passed): `AssertionError: expected 'structured' to be 'Vitals, Symptoms/Review, Labs, Assess…'`. GREEN: `Tests 18 passed (18)`.
- Gate ②: `vitest related dna-writing-style.processor.ts --run`: 1447 of 3059 files, 17079 passed, 19 failed, 1 skipped, 145 files failed. All 145 failed on unbuilt workspace packages in this fresh worktree (`Failed to resolve entry for package "@arcaai/async-contract"`, `Failed to resolve import "@arcaai/room"`). After building those two, those same 145 files: `{'numTotalTests': 1594, 'numPassedTests': 1594, 'numFailedTests': 0}`. `pnpm --filter @arcaai/applications typecheck` clean. ESLint on the processor: 0 errors, 3 `require-description` warnings on directive comments this change did not touch.
- NOT RUN: gate ③ (orchestrator, after merge); live regenerate.

## Plan: OD-4 / OD-5 deterministic features (OD-8 step 3, Major, APPROVED 2026-11-06)
**Approval record:** the owner approved this plan "as recommended" in chat on 2026-11-06. That settles:
- OD-9 (OQ-6): `labRepresentation` is NOT added to `DNA_OUTPUT_SCHEMA`. Code measures it and is the only writer, so OD-4's "closed enum" lives in code. No promote-to-system for this step.
- OD-10 (OQ-7): enum is `markdown_table | inline_slash | none`.
- OD-11 (OQ-8): a table counts only when it contains a term from `dna-style.lab-terms`.
- OD-12 (OQ-9): both word lists are tenant-overridable; the one-bit check by a tenant admin on their own tenant's notes is accepted.
- OD-13 (OQ-10): a clinician reviews the two word lists; this session drafts them. The seeded lists are DRAFT until that review.
- OD-14 (OQ-11): `confidenceScores` is left as the model wrote it.
- OD-15: the OD-7 reading in Implementation Summary, second pass, is confirmed: the drop applies only when the list reaches the end of the value.

Tier: Major. Risk flags: config tier, PHI, contract consumed by note generation.

### Acceptance criteria
- AC-1: Given notes with no listed abbreviation (V2), when a report generates, then `abbreviationFrequency` is `low` whatever the model returned (OD-6).
- AC-2: Given notes with a Markdown lab table (V1), then `styleText` contains `Lab Representation: Markdown Table.`
- AC-3: Given notes with inline slash labs (V3), then `styleText` contains `Lab Representation: Inline Slash Notation.`
- AC-4: Given a tenant `DNA_ANALYSIS` template whose closed schema lacks the field, both values still persist and render, and the report is not rejected (OD-5).
- AC-5: Given PHI-shaped sentinels in the notes, nothing persisted, logged or sent to TEXT carries a count, ratio, matched word or corpus fragment; only enum values leave the measuring step.
- AC-6: Given an unset word list, the model's `abbreviationFrequency` stands and no lab line renders.
- AC-7: Given a tenant value for a key, it wins over SYSTEM; with none, SYSTEM applies.

Out of scope: comparing analyst models (OD-8, after the fixture exists); console changes; backfill code; non-English abbreviation lists.

### Open point 1: config tier
`global-kv`, in a new `dna-style-measurement.descriptors.ts` modelled on `dna-regeneration.descriptors.ts` (`maxScope: 'tenant'`, `failMode: 'open-to-default'`), read through the existing tenant → SYSTEM `tenantSettings.resolve`. Values are SYSTEM rows seeded in `08-dna-writing-style.ts` beside `DNA_REGEN_SETTINGS`. The word lists are a taxonomy, so the descriptor default is an empty list and the content lives only in the seeded row; an unset list turns measurement off (AC-6).

| Key | Type | Proposed SYSTEM value |
|---|---|---|
| `dna-style.abbreviation-terms` | array | reviewed list of clinical abbreviations, matched case-sensitively so `AS` is not `as` |
| `dna-style.abbreviation-medium-at` | number, percent of words | 2, provisional |
| `dna-style.abbreviation-high-at` | number, percent of words | 8, provisional |
| `dna-style.abbreviation-min-words` | integer | 50, below this the model's value stands |
| `dna-style.lab-terms` | array | reviewed list of lab names |
| `dna-style.lab-slash-min-count` | integer | 2 |

Thresholds are provisional until measured on the synthetic persona fixture; the plan does not claim they are right.

### Open point 2: how measured values travel past redaction
- A pure `measureStyleFeatures(texts, config)` in a new file `dna-style-measurement.ts` runs just before `phiRedactor.redact` (`processor.ts:363`). It returns `{ abbreviationFrequency: enum | null, labRepresentation: enum | null }` and nothing else. The processor holds only that small object across the redaction and the TEXT call. No count, ratio or matched word leaves the function, and nothing in it logs.
- **Finding: it must not measure `samples` as a whole.** `buildCorpus` (`processor.ts:849`) puts `AI DRAFT:` text beside `DOCTOR APPROVED:` text, so the model's own wording would count as the doctor's. Each branch instead records the doctor-written texts (approved text, `textSamples`, ingested items), bounded by `dna-regen.max-context-chars`.
- Values are merged into `reportData` after `conformsToSchema` (`processor.ts:474`), so a closed tenant schema cannot reject them (AC-4), and before `buildStyleTextFromSchema`, which gains one line. They render after the abbreviation line; `none` renders no line.
- Lab layout: `markdown_table` needs a `|---|` separator row in a table that contains a lab term. `inline_slash` needs at least `lab-slash-min-count` numeric groups of 3 or more parts that are not date-shaped, so `120/80` and `12/03/2026` do not count. If both occur, the higher count wins.

### Open point 3: how note generation consumes the line
No consumer change. `styleText` is an opaque string everywhere it is read: `prompt-assembly.service.ts:1020-1025`, `harness-internal.service.ts:2150`, `pre-summary.processor.ts:620`, `live-documentation.service.ts:11195`, `consultation-read-model.assembler.ts:108`. Nothing parses it, and `abbreviationFrequency` has no reader outside the processor and seed. `reportData` is `Record<string, unknown>` in the API DTOs, so no route or generated artifact changes. One SDK type gains an optional field (`DnaReportData`, `packages/agentic-sdk-v2/src/types/dna.ts:47`). Whether a note model actually follows the line is not provable by unit test; it belongs to the live check.

### Decisions needed from the owner
- OQ-6: **deviation from OD-4's wording.** Recommended: do NOT add `labRepresentation` to `DNA_OUTPUT_SCHEMA` for the model to fill. OD-5 has code measure it, so a model answer would be thrown away, and leaving the schema alone means no promote-to-system for this step. The closed enum lives in code and is the only value written.
- OQ-7: enum values. Recommended `markdown_table | inline_slash | none`, dropping `prose`: nothing asks for it and it needs a further heuristic.
- OQ-8: gate tables on `lab-terms`? Recommended yes, or a medication table reports `Lab Representation: Markdown Table`.
- OQ-9: word list scope. Rule 2 says tenant-overridable, recommended. Accepted risk to confirm: a tenant admin who edits the list can use the enum as a one-bit "does this word appear" check on their own tenant's notes, once per regeneration. `globalOnly` closes that but is a documented rule 2 exception.
- OQ-10: who reviews the two word lists? A clinician should; this session will draft them for review.
- OQ-11: stale model confidence. `confidenceScores` keeps the model's score for a field code has overwritten. No code reads it. Recommended: leave it.

### Test list (one per AC, lowest layer)
| AC | Test | File |
|---|---|---|
| AC-1 | zero listed words gives `low`; density at each threshold; below `min-words` gives `null` | `__tests__/dna-style-measurement.bug063.test.ts` |
| AC-2, AC-3 | table with lab term; table without; slash triples; `120/80` and dates ignored; both present | same |
| AC-1..3 | synthetic V1/V2/V3 end to end with a stubbed model returning `high` | `__tests__/dna-writing-style.processor.measured-style.bug063.test.ts` |
| AC-4 | template with closed schema lacking the field | same |
| AC-5 | sentinels absent from `reportData`, `styleText` and logger calls; measured before redact; `AI DRAFT` text not counted | same |
| AC-6 | empty lists leave model value, no lab line | same |
| AC-7 | descriptors registered; tenant value wins | `settings-registry/__tests__/dna-style-measurement.descriptors.bug063.test.ts` |
| Seed | SYSTEM rows present | `packages/database/.../seed/__tests__/` |
| PHI scan | the new line scores zero in `scanText` | `packages/database/scripts/__tests__/dna-phi-scan.test.ts` |

### Test-impact map
| Existing test | Impact |
|---|---|
| `dna-writing-style.processor.phi-containment.test.ts`, `.memory.task1034`, `.test.ts` (pin `Abbreviation frequency:`) | None expected: their settings double returns the empty default, so measurement is off. Run in gate ② |
| `.section-order.bug063`, `.hidden-agent.task974`, `.usage.task974`, `.departments.task1102` | None expected, same reason |
| `dna-regeneration.descriptors.task1034.test.ts` | None: new keys go in a new file |
| `dna-phi-scan.test.ts` | Extended, see test list |
| `seed` schema parity tests | None if OQ-6 is accepted; otherwise they change with the schema |

File order: descriptors and seed rows → `dna-style-measurement.ts` → processor capture, merge, render → SDK type. Extra stage ③ gates: none for schema or routes; seed tests for the new rows.

## Implementation Summary, step 3 (OD-4, OD-5, OD-9 to OD-14)
- `dna-style-measurement.ts` (new): pure `measureStyleFeatures`, returns only the two enums. Terms match as whole tokens, case-sensitively, for both lists, so the lab list spells each case that should count (`Creatinine`, `creatinine`). A slash-joined token counts its parts (`BP/HR` is two). Slash groups inside a table do not count as inline notation. On a tie between tables and slash groups, the table wins.
- `dna-writing-style.processor.ts`: each corpus branch records `doctorTexts` (never `AI DRAFT`); measured just before `phiRedactor.redact`; merged after `conformsToSchema` by `withMeasuredStyle`; `buildStyleTextFromSchema` adds the lab line after the abbreviation line. `withMeasuredStyle` also drops any `labRepresentation` from the model, so code stays the only writer (OD-9) even under a tenant schema that declares the key.
- `dna-style-measurement.descriptors.ts` (new, registered in `registry.ts`): the six `dna-style.*` keys. Seed: `DNA_STYLE_SETTINGS` in `08-dna-writing-style.ts`, `name` equal to the descriptor label. SDK: optional `DnaReportData.labRepresentation`.
- **The two seeded word lists are DRAFT, pending clinician review (OD-13).** Thresholds are provisional; the synthetic fixtures in the tests use a short test list, not the seeded lists, so the seeded lists have not been measured on persona notes.
- Limit: terms are single tokens, so a two-word lab name matches only by its listed word.

Evidence.
- RED: 7 failed descriptor tests and the measurement suite failing on the missing module; processor `Tests 8 failed | 1 passed (9)`, for example `AssertionError: expected 'high' to be 'low'` and `expected undefined to be 'markdown_table'`; seed `Failed Tests 9` before the export existed. AC-6 was already green at RED, as it pins the unmeasured behaviour.
- GREEN: `Test Files 3 passed (3)`, `Tests 37 passed (37)` (measurement, processor, descriptors); database seed, seed-global-settings and PHI scan `Tests 104 passed (104)`.
- Gate ②: `vitest related` over the six changed source files: 1559 files, 0 failed; 19996 tests, 19995 passed, 0 failed, 1 skipped. Formatting ran after that; the DNA folder, seed and PHI scan suites were rerun afterwards.
- Typecheck clean for `@arcaai/applications`, `@arcaai/database`, `@arcaai/vox` (vox after building `@arcaai/stt` in this worktree). ESLint 0 errors; 3 existing `require-description` warnings on the processor.
- Test-impact map held: no existing assertion changed. `seed-global-settings.test.ts` gained the new rows in its duplicate check; `dna-phi-scan.test.ts` was extended.
- NOT RUN: gate ③ (after merge); `pnpm --filter @arcaai/ui` tests (out of scope); live regenerate and any cluster or DB step.

## Cluster check 2026-11-06 (read-only, build `dev-16723c51`, no cluster change)
Read with GETs through the signed-in admin console, working tenant ArcaAI.

| Check | Result |
|---|---|
| Six `dna-style.*` keys, `GET admin/settings/registry/:key` | All `sourceScope: code-default`, `version: 0`, both lists empty: **no rows exist** |
| Control: `dna-regen.enabled`, `dna-regen.cron` | `sourceScope: system`, `version: 1` |
| `b0cce4c24` in the build | Yes, so the code is live and turned off by the empty lists |
| SYSTEM analyst row, `GET admin/agents/dna-writing-style-analyst/export` | `source.tenantKind: system`, version 1, model `lms-gemma-4-e2b-it-qat`. Prompt is 807 chars and **lacks the 2026-10-31 "HEADINGS ONLY" paragraph**; the schema carries the headings description |
| Tenant `DNA_ANALYSIS` template, ArcaAI | None listed by `GET admin/prompt-templates?type=DNA_ANALYSIS`. ArcaAI UAT not read |

- **Cause confirmed.** The rows are in the seed only, and neither seed path runs on a seeded cluster. The missing lab line is expected with no rows: an empty lab list returns "not measured" (AC-6).
- **The validation's V2 `low` is not evidence for this fix.** Measurement is off on dev, so `low` was the model's own answer. Clean text comes from the normaliser, not the prompt, which dev lacks. V2 must be rechecked after the rows land.
- Settings plumbing read and sound: `Array` rows parse in `GlobalSettingEntity.parsedValue`, the platform cache admits the `dna-style` namespace, and the registry write lane adopts seeded rows.

### Seeded lists on persona notes
`packages/database/src/__tests__/dna-style-seeded-lists.personas.bug063.test.ts` runs the real seeded values on synthetic V1/V2/V3 notes, closing the gap noted in step 3. V1 `markdown_table`; V2 `low` and `none`; V3 `high` and `inline_slash`, also after the screen's blank-line split. No measurement code changed. The only RED was the test's own fixture: V3 was under `abbreviation-min-words`, so it was lengthened. GREEN: `Tests 4 passed (4)`.

Known limit, not changed: only bare numeric groups count (`Na/K/Cl 138/4.6/102`). A labelled form such as `Na 138/K 4.6/Cl 102` is not inline slash notation to the code. The reporter's `X/Y/Z` does not settle which form their notes use.

### Delivery: OQ-12, decided
**OD-16 (owner, in chat, 2026-11-06): option A.** Ship the DRAFT lists now by a create-only data migration, the TASK-1150 precedent, because a deploy never re-seeds. This changes the order in OD-13: the clinician review still happens, but after the rows land, and its edits go through the settings registry. The lists stay DRAFT until that review. Merging puts them on every cluster at its next Argo sync, so hold the promote for any environment that should not get them yet.

The migration `20261106170000_bug_063_dna_style_settings` (six rows, the seed's ids and values) and its parity test `seed/__tests__/dna-style-settings-migration.bug063.test.ts` are on this branch. Evidence. RED: `Tests 7 failed (7)`, `ENOENT` on the migration. GREEN: `Tests 7 passed (7)`. Applied in an in-memory PGlite with the real table DDL: 0 rows with no SYSTEM tenant, 6 after, and a re-apply kept an admin-changed value. Not run on a real Prisma ledger (`db:migrate` is out of bounds in this lane).

Cluster row changes named, none made by this session:
1. Six SYSTEM `GlobalSetting` rows `dna-style.*`: the migration writes them at the next `hope-db-migrate` run.
2. SYSTEM `dna-writing-style-analyst`: bring `instruction.systemPrompt` to `DNA_ANALYSIS_CONTENT_V3` (author in Global, `POST admin/agents/promote-to-system`). Not needed for `dna-style.*`; the normaliser covers the gap meanwhile. Global's copy was not read.

## Prompt-layer suggestions 2026-11-06 (superseded in part by Prompt comparison below)
Owner direction, 2026-11-06: keep the architecture, data flow and agent and workflow process flow as they are, and fix through prompts, prompt structure and the harness where that can work.

Impact of the fix as merged (`a105a1a5c` and `4e4823f1e`):
- This lane added one data migration, two tests and ticket text. No agent, workflow, harness or route file changed.
- The earlier measurement (OD-5) is logic inside the DNA job, and the owner approved it. It adds no step, model call or contract: `styleText` stays an opaque string, passed unchanged to `{{context.dna_style_text}}`.

| # | Layer | Suggestion | Why | How it reaches a tenant |
|---|---|---|---|---|
| P-1 | Finalize prompt, WRITING STYLE block (`25-agents.ts`, `CASENOTE_FINALIZATION_SYSTEM_PROMPT`) | In "sentence length, register, abbreviation habit, the order in which findings are stated within a heading", add "how lab results are laid out (a Markdown table or inline slash values)" | The block says "and to nothing else", so a correct `Lab Representation` line is excluded from the note. Without this, detecting the token may change nothing in the output | Content: promote to SYSTEM, then reference-set sync. ArcaAI's seed imports the same constant, but its cluster row is its own and needs the same update |
| P-2 | Analyst prompt, SYSTEM row | Promote `DNA_ANALYSIS_CONTENT_V3` (the HEADINGS ONLY rule already in the seed) | Dev's row lacks it. The model then writes sentences that the normaliser has to repair | Configuration: author in Global, `promote-to-system` |
| P-3 | Analyst prompt, new sentence | "For abbreviation frequency, judge only shortened words actually written in the notes. Use low when terms are spelled out in full, and do not count redaction markers or lab values as abbreviations." | Measurement returns nothing below `abbreviation-min-words`, so the model's answer stands on short samples, and neither prompt nor schema defines the levels | Same as P-2 |

Harness: no change suggested. It carries `dnaStyleId` and takes the rendered text. The gateway path also needs no change: `DNA_STYLE_GUIDANCE` already allows "tone, formatting, and section phrasing", so only the durable finalize prompt excluded layout.

Limits: P-1 and P-3 are untested. Both need a run on the three personas, which means calling a model, and P-1 needs a before and after note. The P-1 wording stays inside the style boundary because layout never changes a fact; the block's rule that style may never change what the note says still applies.

Not suggested: moving detection to the prompt in place of OD-5. It would need a schema field (reversing OD-9), a promotion, and a small model (`lms-gemma-4-e2b-it-qat`) judging layout, which is what failed in the issue.

### Prompt comparison 2026-11-06 (owner approved, dev cluster, synthetic notes)
Method: `POST admin/text-generations/generate`, the LLM playground route, 30 calls in working tenant ArcaAI. `gemma-4-e2b-it-qat`, temperature 0, one run per cell, so small differences may not repeat. The analyst calls used dev's own prompt and output schema, and the finalizer calls used dev's own `clinical_note` fragment, with variables filled by hand and no language fragment. No agent, template or setting row changed; usage metering and any guardrail records from the calls remain. Raw model output, without the normaliser or measurement.

Analyst, `abbreviationFrequency` and `sectionOrderPreference`:
| Note | Dev prompt | + seeded headings rule | + P-3 | + headings rule, no example |
|---|---|---|---|---|
| V1 | high; 200 chars, cut | high; `Subjective, Objective, Assessment, Plan` | **low** | high; `Subjective, Objective, Test Results Table, Trend Commentary, Assessment, Plan` |
| V2 | low; 200 chars, cut | low; same SOAP list | low | low; `Subjective history, Objective findings, Assessment and plan` |
| V2 short | low; 83 chars, a phrase | low; `Subjective Objective Assessment Plan` | low | low; `chief complaint history examination plan` |
| V3 | high; 200 chars, cut | high; `Problem list followed by disposition summary` | **low** | high; `problem list followed by specific findings and disposition` |
| V3 short | high; 84 chars, a phrase | high; SOAP list | **low** | high; `Assessment and Plan summary` |

Finalizer, one synthetic transcript with serial labs:
| Style line | Current prompt | P-1 list item | P-1 plus explicit layout instruction |
|---|---|---|---|
| None | Prose, all 10 values kept | Same | Same |
| Markdown Table | Prose, values kept | Prose, values kept | Prose, values kept |
| Inline Slash Notation | Prose, values kept | Prose, values kept | Prose, values kept |

Findings:
- **P-3 rejected.** It turned three correct `high` answers into `low`. Dev's prompt alone was right on all five, so the V2 `high` in the issue did not reproduce on this input.
- **P-2 reworded.** The seeded rule stops the cut sentences, but the model copies its example, so V1 loses `Trend Commentary` and V2 gets SOAP headings it never used. Removing the example kept the note's own headings and left abbreviation answers unchanged. Some output is still a phrase, not a list (V3); the normaliser handles those.
- **P-1 rejected.** It did no harm, but neither wording produced a table or slash values, so a rollout to every tenant buys nothing on this model.
- **Limit that remains:** the style text can report the lab layout, which is what the issue asks, but the current finalizer model will not write notes in that layout. A prompt did not change this. The options are a stronger finalizer model, which needs a comparison and an owner yes, or accepting it.

Seed change: `DNA_ANALYSIS_CONTENT_V3` carries the reworded rule. P-1 and P-3 are out, and `25-agents.ts` is back to its earlier text. Test `seed/__tests__/bug-063-style-prompts.test.ts`. RED: `Tests 2 failed | 1 passed (3)`. GREEN: `Tests 3 passed (3)`, run with a scratch Vitest alias for `@arcaai/types`. Existing suites that import these constants were not run (lane rule); gate ③ covers them.

**OD-17 (owner, in chat, 2026-11-06):** promote the reworded analyst prompt on dev once this branch is merged. Not done yet. Steps, after `33841ede7` is on `dev-2.3`:
1. In Global, create a new `dna-writing-style-analyst` version with `instruction.systemPrompt` set to `DNA_ANALYSIS_CONTENT_V3`, and publish it. Promotion refuses a version that is not PUBLISHED.
2. `POST admin/agents/promote-to-system`, as a platform admin in an elevated tenant-less context. It adds a new SYSTEM version; the old one stays as history.
3. Read `GET admin/agents/dna-writing-style-analyst/export` and confirm the prompt holds the new rule. The analyst is read at runtime, so no tenant sync is needed.

Nothing is needed on the finalizer.

## Cluster QA 2026-11-07 (build `dev-734675c8`, `dev-2.3` at `734675c82`)
Through `admin.taphuynh.dev`, working tenant ArcaAI, on the real **Generate my style** screen, acting as test doctor `auto_6e31d82375c4b924` (no report before this run). Synthetic notes, the same text as the persona test. One run each.

Rows: all six `dna-style.*` keys read `sourceScope: system`, `version: 1`; lists 94 and 75 terms, thresholds 2, 8, 50 and 2. The migration worked.

| Persona | `styleText` on dev |
|---|---|
| V1 | `Sentence structure: mixed. Verbosity: moderate. Lists vs narrative: mixed. Preferred section order: Subjective, Objective, Data/Labs, Commentary, Assessment, Plan. Abbreviation frequency: high. Lab Representation: Markdown Table. Tone: formal.` |
| V2 | `Sentence structure: mixed. Verbosity: moderate. Lists vs narrative: mixed. Preferred section order: History/Subjective, Objective Exam Findings, Plan/Discussion of Next Steps. Abbreviation frequency: low. Tone: formal.` |
| V3 | `Sentence structure: active. Verbosity: moderate. Lists vs narrative: list. Abbreviation frequency: high. Lab Representation: Inline Slash Notation. Tone: formal.` |

| Symptom | Result | Evidence |
|---|---|---|
| Missing layout tokens | PASS | V1 Markdown Table, V3 Inline Slash Notation, and V2 no lab line although it has `128/76`. `reportData.labRepresentation` is `inline_slash` on V3 |
| Abbreviation frequency | PASS | V2 `low`, V1 and V3 `high` (OD-6) |
| Truncation and syntax leak | PASS | No cut sentence, stray `(`, arrow or dangling word in any report |

Observations, not defects in this issue:
- V3 has no section order line: the model's value failed the heading filter, so `sectionOrderPreference` is `''`. By design (2026-10-31), but that information is lost. The reworded prompt also returned a phrase for V3 in the comparison, so promotion may not fix it.
- V2 reads `Lists vs narrative: mixed` for a purely narrative note. This is the model's own answer; the issue reported `narrative`.
- Generated style does not change note layout on the current finalizer model (Prompt comparison).

NOT RUN: the reporter's own notes (OD-6); labelled slash values such as `Na 138/K 4.6/Cl 102`; a note with one slash group, below the minimum of 2; ArcaAI UAT and other tenants; a tenant override of a list; the analyst promotion, excluded from this pass; a read of the Global analyst row.

Test data left in ArcaAI: three reports on `auto_6e31d82375c4b924` (`01a1b29f-3d18-797c-ab0e-bec60187b38c`, `01a1b29f-987d-7280-aba9-3093a3dbe346`, `01a1b29f-f6ed-766a-b8be-2950b29b728c`). The V3 report is that doctor's active style. Impersonation audit entries also remain. No patient or consultation was created, so no `QA-1107-` id was needed.

Word lists: the clinician review (OD-13) need not block closure. OD-16 already moved it after the rows, the issue's symptoms pass on the DRAFT lists, and later edits go through the registry. It stays open as its own task. The lists have been measured on three synthetic notes only.

Analyst promotion: unblocked by the merge (`33841ede7` is on `dev-2.3`; dev's SYSTEM row is still version 1, 807 chars). The steps under OD-17 now read, in order:
1. Working tenant Global: `POST admin/agents/<Global analyst id>/versions`, then `PATCH admin/agents/<new id>` with `instruction.systemPrompt` = `DNA_ANALYSIS_CONTENT_V3`, then `POST admin/agents/<new id>/publish`.
2. Clear the working tenant, as a platform admin: `POST admin/agents/promote-to-system` with `{ "sourceSlug": "dna-writing-style-analyst" }`.
3. `GET admin/agents/dna-writing-style-analyst/export`: expect SYSTEM version 2 and the new rule. Then regenerate V1, V2 and V3 and compare.

Risks: the Global row was not read, so its existence and state are unconfirmed. Rollback is unverified: promotion keeps SYSTEM version 1 as history, but whether `activate` works on a SYSTEM row was not checked.

## Rollout notes (OD-8 step 4; nothing here has been run, each cluster step needs owner approval)
1. Normaliser and measurement reach dev through the normal pipeline promote. Neither needs a migration.
2. Read the SYSTEM analyst row. If it lacks the headings-only rule, author in Global and call `POST admin/agents/promote-to-system`, or reseed. Not needed for OQ-6 as recommended, but the 2026-10-31 prompt rule still depends on it.
3. The `dna-style.*` SYSTEM rows arrive by migration (OD-16). A reseed is not a route on a seeded cluster: `hope-db-seed` exits 0 once the SYSTEM tenant exists and `hope-db-migrate` runs `RUN_SEED=none`. A clinician then reviews the two draft lists (OD-13), and changes go through the settings registry.
4. Check for a tenant `DNA_ANALYSIS` template on the tester's tenant. Measured values apply either way, but its prompt keeps its own wording.
5. Regeneration. Reports do not self-heal, and there is no backfill route: `POST .../schedule/run` queues only clinicians with `dna-regen.min-new-samples` new memory samples, so it will skip most. **Reports generated from pasted text cannot be regenerated at all, because `textSamples` are not stored; they need the note pasted again.** The one-off is therefore per clinician through **Generate my style**, or a small admin job if the owner wants one.
6. Acceptance: regenerate V1/V2/V3 with synthetic notes, confirm V2 = `low` and both lab lines, then confirm V1 and V3 with the reporter (OD-6).

## Change History
- 2026-11-07: cluster QA on `dev-734675c8`: rows present, V1, V2 and V3 pass on the real screen. Analyst promotion not run. Status left In Progress for the owner.
- 2026-11-06: owner approved promoting the analyst prompt after the merge (OD-17); waiting on the merge.
- 2026-11-06: prompt comparison run on dev with owner approval. P-1 and P-3 rejected on the evidence and removed from the seed; the analyst headings rule reworded without an example.
- 2026-11-06: owner asked to draft the suggestions; P-1 and P-3 edited in the seed with tests. No cluster row changed, and no model called.
- 2026-11-06: branch merged to `dev-2.3` as `a105a1a5c`. Owner direction to prefer the prompt and harness layers recorded; suggestions P-1 to P-3 proposed, none applied.
- 2026-11-06: owner chose OQ-12 option A (OD-16); row migration and parity test applied to this branch. Clinician review of the lists still open.
- 2026-11-06: cluster check on `dev-16723c51` (read-only): `dna-style.*` rows absent, analyst prompt lacks the headings rule. Added the seeded-list persona test. Row delivery migration prepared as a patch, not merged, pending OQ-12. Status stays In Progress.
- 2026-11-06: owner named `dev-2.3`; merged as `4e4823f1e` (parents `df1b92702`, `b0cce4c24`; not pushed). Post-merge on that commit: `vitest related` 1548 files, 0 failed, 19935 passed, 1 skipped; typecheck exit 0 for applications, database and vox. Gate ③ NOT RUN. Rollout steps not started.
- 2026-11-06: owner approved the step 3 plan as recommended (OD-9 to OD-15); deterministic features implemented on `agent/bug-063-dna-style-967e47`; gates ① and ② green; word lists await clinician review.
- 2026-11-06: baseline recorded (DB checks NOT RUN); normaliser fixed under OD-7; step 3 plan, OQ-6 to OQ-11 and rollout notes written, awaiting owner approval.
- 2026-11-06: owner approved OD-4 to OD-8; implementation handed to its own session.
- 2026-11-06: owner reopened this ticket (answers OQ-5); Status back to In Progress. OQ-1 to OQ-4 still open; no fix started.
- 2026-11-06: read-only re-investigation for open issue #63: per-symptom findings added; found the V3 normaliser defect; Status left unchanged for the owner (OQ-5).
- 2026-10-30: created from GitHub issue #63 (read-only investigation).
- 2026-10-31: OD-1..3 recorded; processor normalisation + seed prompt rule implemented; status Completed.
- 2026-10-31: review fix: Unicode/lowercase headings accepted, empty result stored as '' instead of failing, removed the cap-based last-heading drop (undecidable for a clean list; sentence tails are already cut at the sentence/paren boundary).
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): NOT RUN — as BUG-059.
- 2026-11-07: closed by the owner (Tap Huynh) after all three symptoms passed cluster QA on `dev-734675c8`. Reporter confirmation on their own V1 and V3 notes was not required for closure. Analyst prompt promotion (OD-17) has not run.
