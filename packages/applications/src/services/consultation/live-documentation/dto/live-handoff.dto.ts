import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * TASK-932 R-16a — the LIVE HANDOFF: what the durable interpreter reads at the close of a
 * consultation, so its `onEnd` finalizer can bind the note the live lane actually produced.
 *
 * ## Why this exists
 *
 * A consultation-bound interpreter run SKIPS every `realtime` node (`_has_live_owner`,
 * `apps/harness/.../interpreter/workflow.py`) so exactly one runtime executes it — the live
 * executor in this service. That rule closed a double-write hazard and opened a different hole:
 * a skipped node stores no output, so the durable consumer of one (`n_finalize`, the seeded
 * `casenote-finalization` agent) resolved `bound_inputs: {}` and degraded with
 * "core.agent: nothing bound on `in`/`context` to generate from" on EVERY consultation.
 * Measured on the dev stack 2026-09-09: 29 consultations in `DRAINING`, none with a
 * `RAW_SUMMARY`.
 *
 * This is the handoff that closes it. Not a new store: {@link LiveHandoffResponse.outputs} is
 * the realtime executor's OWN `RealtimeRunResult.outputs` — the last successful output of each
 * node, keyed by node id, in the exact shape the durable lane would have cached — so the
 * interpreter binds it through the declared socket table with no special case on either side.
 *
 * ## This is a PHI transport
 *
 * `outputs` carries the running clinical note and the session's entities, and `context` carries
 * the clinician's own writing profile. Same class as `consultation:live-summary:{id}`: service-
 * token guarded, tenant-scoped, never logged.
 */
export class LiveHandoffResponse {
  @ApiProperty({
    description:
      'Whether the live session has finished and handed off. `false` means "ask again" — the clinician is still recording, or has not started; the interpreter polls and NEVER treats an absent handoff as an empty one, because an empty note published mid-consultation is the failure this flag exists to prevent.',
  })
  ended: boolean;

  @ApiPropertyOptional({ description: 'When the live session handed off (ISO 8601). Absent while `ended` is false.' })
  endedAt?: string;

  @ApiPropertyOptional({
    description:
      'Why `ended` is false although capture is over. `NOTE_PLAN_COMPOSING`: the live session handed off, but the note plan is still being composed (it waits for each encounter’s fact ledger). The read waits for it only for a bound well below the harness client timeout, then answers this; the composition finishes in the background and the next poll is answered from the handoff record. `SUMMARY_TRIGGER_MANUAL` (TASK-1101): the consultation is stopped, its summary trigger is manual, and no note request has released this transcript state yet; the run keeps polling until one does. Absent on every other answer.',
    enum: ['NOTE_PLAN_COMPOSING', 'SUMMARY_TRIGGER_MANUAL'],
  })
  pendingReason?: 'NOTE_PLAN_COMPOSING' | 'SUMMARY_TRIGGER_MANUAL';

  @ApiProperty({
    description:
      "The live lane's final outputs, keyed by the graph node id that produced them, filtered to the node ids the caller asked about. Each value is that node's own output object (a `core.agent` running the note publishes `{ text, sections, … }`). TASK-1022: on a note output (one carrying `sections`) the handed-off `text` is the HEADED rendering — `## <title>\\n<content>` per section in template order, `Not discussed` under an empty section, the `Running Summary` parser fallback without a heading, the flat text kept when nothing was said — because the finalizer binds the `out` socket, which the `core.agent` registry declares as `text`. The live session's own `text` (the NER offset base) is unchanged. Legitimately EMPTY for a consultation that never recorded — the finalizer then degrades with its own named reason rather than being handed a fabricated note.",
    type: 'object',
    additionalProperties: true,
  })
  outputs: Record<string, Record<string, unknown>>;

  @ApiProperty({
    description:
      "Run-context additions the durable lane overlays onto its `trigger.context`. TWO INDEPENDENT HALVES. (1) CLINICAL, always present once the consultation row is readable: `visit_type` (the catalogue key — `new-visit` or `revisit`, which is the enum the seeded `n_visit` condition compares, never a label), `current_department`, `language` (the declared language CODE; `''` when undeclared) and the six remaining v1 pre-summary names, all built by the same `buildPreSummaryVariables` the realtime lane's own trigger context is built from, so the two lanes cannot drift on what an absent value means. `chief_complaint` is deliberately NOT carried — it is a placeholder the workflow's trigger-context schema already defaults, and publishing `''` would claim this lane knows the complaint. `formatted_vitals` and `formatted_previous_visits` ARE carried, from what the CLIENT stated at `open`: the vitals object the clinic measured and the prior-visit history, both persisted as context items and therefore readable long after the session is gone (they resolve to the builder's declared absence values — `Not available` / `''` — when the client stated neither). `formatted_vitals` was previously excluded because the only vitals available were this recording's NLP-extracted readings, which are session state; that is a statement about the SOURCE, not about the name. (2) DNA: the clinician's EFFECTIVE writing style (`dna_style_text`, `dna_style_id`) and their redaction/rewrite rules (`dna_redaction_rules` — the `{ id, type, match, pattern, replacement?, note? }` objects the harness `apply_redaction` activity takes, ABSENT rather than `[]` when the doctor authored none) plus, under the SAME gate, `dna_redaction_rules_text` — those rules as a human-readable bullet list for the finalizer prompt (TASK-1034 R3; advisory, the deterministic pass stays the guarantee). TASK-1181 OD-14: once the consultation row is readable, `dna_style_text` and `dna_redaction_rules_text` are ALWAYS present and `''` when they do not apply (gate off, none authored, failed read); `dna_style_id` and `dna_redaction_rules` stay absent then. Both DNA halves are resolved from ONE report and one decrypt, each behind its OWN gate — the tenant's `agent.dna_style` / `agent.dna_redaction` declaration AND the doctor's toggle — so a tenant that enabled one and not the other gets exactly that, and neither ever travels in a caller-composed run payload where it could be supplied or spoofed. (3) TASK-1022 HEADINGS, present only when the live session froze a document template: `document_headings` (the template's section titles as a numbered plain-text list, `1. New Complaints\\n2. …`, which the seeded finalizer prompt binds) and `document_heading_list` (the same titles as an array). They ride the handoff RECORD, not the consultation row. The whole object is `{}` only when the consultation row cannot be read AND the session froze no template.",
    type: 'object',
    additionalProperties: true,
  })
  context: Record<string, unknown>;
}

/** The Redis-held record `LiveDocumentationService.stop` writes and the route reads back. */
export interface LiveHandoffRecord {
  endedAt: string;
  tenantId: string;
  /**
   * The session's live outputs, COPIED: every note output (one carrying `sections`) has its `text`
   * replaced by the HEADED rendering (TASK-1022, `headedHandoffOutputs` in the service).
   */
  outputs: Record<string, Record<string, unknown>>;
  /**
   * TASK-1022 — the section titles of the document template the live session FROZE, in
   * checklist order. Absent when the session froze none (and on every record written before).
   * Published in the handoff `context` as `document_headings` / `document_heading_list`.
   */
  documentHeadings?: string[];
  /**
   * TASK-1045 — the slug of that frozen document template, so the composed note plan writes the
   * SAME sections the finalizer is told to keep. Absent when the session froze none (the platform
   * shape, or no template configured) and on every record written before.
   */
  documentTemplateSlug?: string;
  /**
   * TASK-1045 — the frozen lane's note nodes (`RealtimeLane.handoffNoteNodeIds`): the ids the read
   * hands the composed note plan on, whether or not the live lane produced an output for them.
   * Absent when the lane has none (and on every record written before).
   */
  noteNodeIds?: string[];
  /**
   * The consultation encounter the record was written for. The record is keyed by consultation
   * and outlives its recording, so a read for a LATER encounter must not take an earlier one's
   * record for its own. Absent on records written before it existed (and when the encounter could
   * not be read).
   */
  encounterSeq?: number;
}
