# BUG-063: My DNA Writing Style - truncated style text, syntax leak, wrong abbreviation frequency, missing layout tokens

| Field | Value |
|---|---|
| Status | Pending |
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

## Implementation Summary
Not started.

## Change History
- 2026-10-30: created from GitHub issue #63 (read-only investigation).
