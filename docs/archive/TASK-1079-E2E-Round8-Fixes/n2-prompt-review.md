# TASK-1079 lane N2 — regenerated-note quality: decoding proposal, prompt review, regression guard

Status: **Review**. Lane N2 of TASK-1079 (e2e round 8). Branch `worktree-agent-a1fff26b28b800ffc`, base `dev-2.2` @ `53ec840aa`.

## The problem (e2e round 8)

A regenerated final note is sampled at the regenerate temperature floor (0.3) on the small local model (`lms-gemma-4-e2b-it-qat`). The note's quality varied, not just its wording:

- One v2 wrote "Not discussed" for Treatment History and for Diagnosis, and put "Good Morning" under Patient Education.
- Another v2 kept LaTeX and a repeated sentence.
- One note dropped the plan line "come back with the ECG/troponin results".
- One note dropped the ECG result from Investigations.
- v3 recovered, so the cause is sampling variance, not one fixed prompt failure.

---

## A. Decoding: proposal only (no live value changed)

### Where the values come from (configuration, never code)

| Value | Source | Today |
|---|---|---|
| Regenerate temperature | `notePlan.regenerate.temperatureFloor`: `global-kv`, platform-only, consumed by the harness (`consultation-note-composition.descriptors.ts`). The harness mirrors it in `apps/harness/src/harness/services/note_plan/regen_sampling.py`. | **0.3** (descriptor default) |
| First-run temperature | The finalizer agent's `parameters.generation.temperature` (`CASENOTE_FINALIZATION_PARAMETERS`, `seed/25-agents.ts`). ArcaAI's own `casenote-finalization` reuses it. | **0** |
| top-p | Agent `topP` is unset, so apps/text fills in the platform `text.generation.topP` or its floor of 0.95 (`apps/text/.../core/defaults.py`). | **≈0.95** |
| seed / min_p | Not accepted by apps/text's request model, and not forwarded on the note-plan path. | n/a |

### Evidence

1. **The variance is content, not wording, and it is not systematic.** In r8, three different v2 failure shapes appeared and v3 recovered, all on the same inputs and prompt. A fixed prompt defect would repeat.
2. **Every section group is an independent sample.**
   - The floor applies to every plan call (`core.py` `_run_note_plan_finalizer`; `activities.py` `execute_note_plan`).
   - Before this lane it also applied to the one repair call, the call meant to put lost facts back.
   - With N groups, P(at least one degraded section) = 1 − (1 − p)^N.
3. **Each section is a constrained JSON string (`section_response_format`).** The first sampled token of a section largely commits it.
   - The system prompt names the literal `Not discussed` as the empty-heading marker. That makes "Not" a high-prior first token, and at T = 0.3 the second-ranked choice is taken often enough to show up across a handful of regenerates.
   - The same tail produces "Good Morning" (the transcript opens with greetings) and LaTeX unit spellings.
4. **top-p ≈ 0.95 truncates almost nothing at T = 0.3.** The low-probability tail that greetings and markup come from stays in play.
5. **What the floor exists for (TASK-1078 L3) needs only divergence, not a large temperature.** A temperature-0 regenerate reproduced v1 byte for byte. Any non-zero temperature breaks byte identity; the question is how far past that the floor needs to go.

### Recommendation (owner approves in step 2)

| # | Change | How | Why |
|---|---|---|---|
| R1 | Lower `notePlan.regenerate.temperatureFloor` from 0.3 to **0.15** | Config: a platform settings write. No code change. | Halves the logit perturbation, so the regenerate still differs in wording while far fewer first tokens flip. |
| R2 | Set the new `notePlan.regenerate.topP` to **0.8** | Config. The mechanism is added in this lane at default **1 = off**. | Cuts the tail that greetings, markup and the spurious "Not discussed" come from. A lower agent top-p is kept. |
| R3 | Keep the repair call at the agent's own sampling (0) | **Implemented** in this lane: only section calls vary, the repair does not. | The repair puts back what the varied calls lost, so it must not vary itself. |

**Measure before flipping R1/R2** (needs model approval, not done here). Replay the r8 consultation with 5 regenerates at each of (0.3, 0.95), (0.15, 0.95) and (0.15, 0.8). Count per run:
- notes byte-identical to v1 (must stay 0);
- the regression-guard gaps from section C;
- greeting / LaTeX / meta hits.

Pick the lowest setting with 0 identical notes.

**Alternatives considered and rejected:**
- `seed` with temperature 0: greedy decoding ignores the seed, and apps/text has no seed field.
- `min_p`: not in apps/text's request model or the provider adapter; it would mean an apps/text change.
- Best-of-N with a judge: N× the GPU time on the local model.

---

## B. Prompt review: what a regenerate actually sends

### The composed message (governed lane: the live finalize and regenerate)

The `core.agent` finalizer composes its own system message (`_compose_agent_messages`). It sends the plan's blocks as the user prefix and the plan call's directive last. A regenerate sends exactly what a first finalize sends, at the floor temperature. Nothing says "rewrite", and the previous note reaches the model only as `draft_clinician`, plus `draft_ai` when warm start is on.

**SYSTEM**, pieces joined by blank lines:

1. **Platform rules** (`packages/workflow-contract/src/platform-rules.ts`, code). Rule 4 says "Omit, do not invent. If a section of the note has no supporting content, leave it out…".
2. **`clinical_note` fragment** = `CASENOTE_FINALIZATION_SYSTEM_PROMPT` (`seed/25-agents.ts`; seed-owned, frozen into the agent at publish). It contains:
   - an opening paragraph: write from the transcript, never from the draft; grounding; the latest encounter wins; never add plans of your own; English only;
   - `=== DOCUMENT HEADINGS ===` with the numbered template headings: exact headings and order as `## `; "A heading with nothing recorded for it gets exactly the line `Not discussed`";
   - `=== CLINICIAN REDACTION RULES ===` and `=== WRITING STYLE ===` (DNA);
   - `=== COMPLETENESS ===`: "Then write every **abnormal** vital or result, every order and **the** follow-up, from every encounter";
   - the output contract: "Return a JSON object with `case_note`…".
3. ArcaAI only: the conditional `same_day_return` fragment (`07b-arcaai-clinical-templates.ts`).
4. **`output_language_policy`**: English (tenant PromptTemplate).

**USER**, rendered from the pinned contract fixture `single_pass_two_encounters` (`render_user_prefix`):

```
<<<EXTERNAL_DATA section="pre_summary">>>
--- Pre-summary ---
Known type 2 diabetes on metformin.
<<<END_EXTERNAL_DATA>>>

<<<EXTERNAL_DATA section="encounter_1">>>
--- Encounter 1 transcript (new-visit) ---
[S1 E1 Doctor 00:04] What brings you in today?
[S2 E1 Patient 00:09] Chest tightness for two days.
[S3 E1 Doctor 01:12] I am sending you for an ECG and troponin.
<<<END_EXTERNAL_DATA>>>

<<<EXTERNAL_DATA section="results">>>
--- Results ---
[R1] Troponin 12 ng/L (normal).
<<<END_EXTERNAL_DATA>>>

<<<EXTERNAL_DATA section="encounter_2">>>
--- Encounter 2 transcript (re-visit) ---
[S4 E2 Doctor 00:02] Your ECG and troponin are normal.
[S5 E2 Doctor 00:40] Increase metformin to 1000 mg twice daily and review in four weeks.
<<<END_EXTERNAL_DATA>>>

Write all sections: Subjective, Objective, Assessment, Plan.
```

Live plans also carry:
- the `previous_plan` and `today` blocks;
- the draft blocks;
- the in-block code instructions: interval, vitals, the citation rule;
- the history-rule and allergy-owner sentences on the directive.

**Response constraint.** `json_schema` with one required string per section key of the call (`executor.section_response_format`).

The harness-doc lane (section regenerate, legacy) differs in three ways: it sends `plan.system` (apps/api `PromptAssemblyService`), which adds a fixed language step, `NOTE_INPUTS_GUIDANCE` and the prior-visit guidance.

### Findings

| # | Kind | Finding | Effect on a sampled note |
|---|---|---|---|
| F1 | **Contradiction** | Platform rule 4 says "leave it out". The seed body says an empty heading "gets exactly the line `Not discussed`". The JSON schema REQUIRES every key. ArcaAI's frozen document-template instruction (live lane only) says never write "not discussed". | Three answers to "what goes in an empty heading". The literal marker is the only one the schema allows, so it is the model's safe default whenever it is unsure. |
| F2 | **Missing counterweight** | "A heading with nothing recorded for it gets exactly the line `Not discussed`" sits beside "a statement you cannot support is not written" and "never add … plans of your own". Nothing says "never for a heading the transcript covers". | e2e r8: Treatment History and Diagnosis written as "Not discussed" though covered. |
| F3 | **Wrong scope** | COMPLETENESS asks for "every **abnormal** vital or result". `NOTE_INPUTS_GUIDANCE` (harness-doc lane) says the same. | A normal ECG is, by the prompt's own words, optional. e2e r8 dropped the spoken ECG result from Investigations. |
| F4 | **Wrong scope** | COMPLETENESS asks for "**the** follow-up", singular. Nothing names an instruction to return with results. | "Come back with the ECG/troponin results" is a conditional instruction, not "the follow-up". e2e r8 dropped it. |
| F5 | **Missing directive** | No sentence anywhere forbids greetings / small talk, LaTeX / markup, or meta remarks about the sources or instructions. The post-pass converts some LaTeX units after the fact (TASK-1077). | "Good Morning" under Patient Education; LaTeX kept. |
| F6 | **Contradiction** | The seed body asks for the whole note (`## ` headings, "Every heading appears exactly once", `case_note` JSON). The plan call is constrained to its own section keys and told "Write all / only these sections". | Mostly absorbed by the schema. On grouped calls it invites a model to restate other groups' content, a source of repeats. The seed comment already notes the schema overrides it. |
| F7 | **Contradiction** | "write it from the transcript, never from the draft" (seed) against the `draft_clinician` block labelled "Clinician-edited sections (keep their meaning)". | The model may drop a clinician edit the transcript does not literally state. Not an r8 failure; recorded only. |
| F8 | **Redundancy** | English is stated in the seed body and in the language policy (governed lane), plus a fixed language step on the harness-doc lane: three times. | Token cost only; no conflict. |
| F9 | **Redundancy** | Repetition rules are stated as "state it only once" (seed) and through the post-pass collapse (TASK-1074/1078). | None; the post-pass is the guard. |
| F10 | **Tension** | The ArcaAI same-day fragment ("DEFINITIVE plan … overrides any instruction not to restate the previous plan") against the seed "never add … plans of your own" and the `previous_plan` block ("review exactly these items … and nothing else"). | Only on a same-day return. Recorded, not changed. |

### Before / after: implemented (code- and seed-owned only; the Document template is untouched)

**1. Per-call directive (code-owned, `note-input-composer.service.ts`; reaches every tenant at once).** Every plan directive (single pass, section groups, latency groups, section regenerate) now ends with `NOTE_CONTENT_RULE`. This answers F2, F4 and F5 where the small model reads last.

Before:
```
Write all sections: Subjective, Objective, Assessment, Plan. [history rule when history blocks exist]
```

After:
```
Write all sections: Subjective, Objective, Assessment, Plan. [history rule when history blocks exist] Section text is clinical note text only: no greeting or small talk, no LaTeX, HTML or other markup (units as plain text), and no remark about the sources, these instructions or yourself. Keep every investigation result and every order or instruction to return (such as to come back with the results) that the consultation states, and write "Not discussed" only under a heading nothing in the input speaks to.
```

The directive digest (TASK-1078) is computed from the composed directive, so apps/text still skips screening it. A copy of the rule written into a section is stripped by `coverage.strip_repair_directives` (new patterns), like a copied repair instruction.

**2. Seed `CASENOTE_FINALIZATION_SYSTEM_PROMPT` (seed-owned; reaches a tenant only on the next seed or republish of `casenote-finalization`).** This answers F2, F3 and F4.

Before:
> A heading with nothing recorded for it gets exactly the line `Not discussed`: never a paraphrase of it, and never content of your own.
>
> Then write every abnormal vital or result, every order and the follow-up, from every encounter.

After:
> A heading gets exactly the line `Not discussed` only when no transcript line, ledger fact or result in the input speaks to it: never a paraphrase of it, never content of your own, and never under a heading the input does speak to.
>
> Then write every vital stated and every result discussed, normal ones included, every order, and every follow-up or instruction to return (such as to come back with results), from every encounter.

**3. `NOTE_INPUTS_GUIDANCE` (code-owned, harness-doc lane).** This answers F3 and F4.

Before:
> …carry every allergy (with its reaction), current medication (with its dose), abnormal vital or result, order and follow-up from EVERY encounter…

After:
> …carry every allergy (with its reaction), current medication (with its dose), vital stated, result discussed (normal ones included), order, and follow-up or instruction to return from EVERY encounter…

### Proposed only (owner decision; not implemented)

| # | Proposal | Why not implemented here |
|---|---|---|
| P1 | Resolve F1: change platform rule 4 to "…leave it out, or, where the note's template requires the heading, write only the marker the template names". | Platform rules are a cross-language parity contract (`compose-messages.fixture.json`, TS + Python) under governance versioning (`PLATFORM_RULES_VERSION`). Changing them is a versioned contract change. |
| P2 | Resolve F6: drop "Return a JSON object with `case_note`…" and "Every heading appears exactly once" from the seed body on the plan path, or gate them on the single-prompt path. | The same seed body serves the non-plan (single-prompt) finalize path, which still needs them. |
| P3 | Resolve F7: the governed lane does not carry `NOTE_INPUTS_GUIDANCE` ("Clinician-edited sections … keep their meaning"); add an equivalent sentence to the seed body. | Behaviour change outside r8's failures; needs owner sign-off. |
| P4 | ArcaAI's frozen document-template instruction (RULE 3 "never write … not discussed") conflicts with the finalizer marker. | The Document template is frozen (owner rule). Recorded for the owner. |
| P5 | A deterministic post-pass rule that removes a greeting-only sentence ("Good morning.") from any section. | `postpass.py` is under active change in sibling lanes. The directive rule plus the regression guard cover r8. |

---

## C. Regression guard: a regenerate never silently loses content

**Data.**
- apps/api's composer adds `previousSections` to the plan envelope: the latest note version cut into template sections, the recorded-facts box left out (`previousSectionsOf`).
- It is optional in `notePlanEnvelopeSchema`, so a cached envelope without it still parses.
- It is **never prompt input**: warm start still decides whether the model sees the AI draft.
- The harness reads it into `NotePlanEnvelope.previous_sections`.

**Detection** (`apps/harness/src/harness/services/note_plan/regen_guard.py`, pure). Only on a **superseding** run:
- governed: `payload.superseding`;
- harness-doc: `vary_sampling`, and only when the retry carries no safety-sensor feedback, because restoring what a sensor flagged would undo its fix.

Each section the run wrote is compared with the previous version's section. It is a regression when either holds:
- **It is now unwritten** ("Not discussed", empty, "None.", "N/A") and the previous version stated grounded content there.
- **It no longer states a grounded term** the previous version stated there. A term is an acronym or code (ECG, HbA1c), a value with a unit, or a content word of six or more letters minus a filler lexicon. It counts when either:
  - the term is gone from the whole note, or
  - two or more terms were lost (one term moving to another section is a move, a run of them is a dropped sentence).

**Grounded** means stated by a non-draft input block (transcript, ledger, results, uploads, history). So a greeting or an invented drug in v1 can never be "restored": dropping it is a correction.

**Action.**
1. Each regression is an `ungrounded` coverage gap on its section; its detail names the lost terms.
2. The executor's **one repair call** is asked to restore it (the detail is its `Fix:` line), at the **agent's own sampling**.
3. After the repair and the post-pass, the regression gaps are recomputed on the note as stored. What is still lost stays a gap, so the note goes to review.
4. A section whose group failed keeps its own "not generated" gap and is not double-flagged.
5. With no ledger (coverage `unchecked`), a regression still gets its repair.

**Not covered.** A first finalize: there is no previous version, and the behaviour is unchanged.

## Rollout notes

- **Code-owned directive and guard:** take effect on deploy (apps/api + harness). No migration; no route change.
- **New descriptor `notePlan.regenerate.topP`:** default 1 (off). No behaviour change until the owner sets it.
- **Seed sentence changes:** reach existing tenants only through a reseed or a republish of `casenote-finalization`. Platform and ArcaAI both reuse the constant; a published agent freezes its instruction.
- **Deploy order:** apps/api first or together. A harness reading an old envelope finds no `previousSections` and runs unguarded (no failure).
