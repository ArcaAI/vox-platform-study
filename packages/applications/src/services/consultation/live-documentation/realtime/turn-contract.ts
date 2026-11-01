/**
 * TASK-939 OD-2(a) — the TURN contract for a partial-summary flush.
 *
 * ## What changed, and why it had to be a shape change
 *
 * A realtime turn used to emit the WHOLE document: the response schema demanded every section's
 * full body, the prior note was handed back as an unlabelled `\n\n` join of section bodies, and the
 * seeded template instructed *"re-emit the whole note each time"*. So every turn rewrote text the
 * clinician had already read — the note tore down and re-rendered every ~20 seconds — and every
 * turn paid output tokens for the entire note rather than for what had just been said.
 *
 * The instruction to "keep prior content" was already there, in two places. It did not hold,
 * because nothing PREVENTED a rewrite: merge was a request, not a mechanism. Here prior text is
 * not re-emittable at all. A turn says:
 *
 * | Field | Meaning |
 * |---|---|
 * | `addition` | text to APPEND to this section. The ordinary case |
 * | `revision` + `contradiction` | replace this section, because the new transcript contradicts what is written |
 *
 * Byte-stability is then a property of the shape rather than of the model's cooperation, and a
 * turn's cost is proportional to what was actually said.
 *
 * ## Why `revision` is one field and not a list of find/replace edits
 *
 * A `corrections[]` of `{find, replace}` pairs is the obvious alternative and it is worse: an LLM
 * emitting a `find` string that does not match the stored text byte-for-byte produces a SILENT
 * no-op, so a correction the clinician needed simply does not happen and nothing reports it. A
 * whole-section `revision` always applies, and the `contradiction` requirement is what stops it
 * becoming the old behaviour under a new field name — exactly the shape of the store's existing
 * `deletion-without-contradiction` rule, for the same reason: a model silently replacing what it
 * said two turns ago is indistinguishable, to a reader, from the clinician never having said the
 * first thing.
 *
 * ## Scope
 *
 * This is the REALTIME turn schema only. `CompiledDocumentTemplate.responseFormat` is a PERSISTED
 * artifact (`DocumentTemplateVersion.compiled`) and the finalisation path's contract, so it is
 * untouched and needs no recompile or `compilerVersion` bump: the turn schema is DERIVED here, at
 * call time, from the same `sectionKeys` and `checklist`.
 *
 * ## TASK-1001 OD-5 — the append guard is per SENTENCE, not per addition
 *
 * The guard above was `!before.includes(addition)`: a case-, whitespace- and punctuation-sensitive
 * containment test of the WHOLE trimmed addition. One decrypted consultation showed what that
 * misses. Two genuine blocks `S1` and `S2` were stored (joined, as storage always joins, with
 * `\n\n`), and five further copies accumulated on top of them: `S1 + S2` restated as one addition
 * joined by a single SPACE — so not a contiguous substring of `S1\n\nS2` — twice; `S1' + S2` where
 * `S1'` differed by one space inside a drug name; `S2` then `S1` reordered; and `S2` with its doses
 * respaced (`1000mg` → `1000 mg`). Every shape sails through a whole-addition containment test.
 *
 * **Every one of them was an exact-sentence repeat modulo whitespace, punctuation or ordering — not
 * one was a paraphrase.** That is why the fix is exact-normalised SENTENCE dedup and nothing more.
 * Similarity or paraphrase matching would drop clinical content the clinician actually said, and a
 * silently missing sentence is a worse defect than a duplicated one (OD-5).
 *
 * Two rules keep it on the safe side of that line:
 *
 * - normalisation is for COMPARISON ONLY — every surviving sentence is appended in its original
 *   text, in its original order. Nothing lowercased or respaced is ever written; and because
 *   normalisation removes whitespace rather than digits, `1000mg` and `100mg` stay distinct, so a
 *   sentence differing in a number, dose, date or laterality is NEW and is appended.
 * - a sentence is eligible to be dropped only when it is at least two words (see `splitSentences`).
 *
 * ## TASK-1001 (wave 2) — a repeat ACROSS sections is FLAGGED, never dropped
 *
 * The per-section guard above cannot see one turn writing the same paragraph into two DIFFERENT
 * sections (observed: `family_history` and `diagnosis`), and by design it must not: the same
 * clinical fact legitimately belongs in two sections all the time — a drug under treatment history
 * AND under the plan of care — so deleting a cross-section repeat could silently lose content,
 * which OD-5 ranks worse than a duplicate. The owner's decision (2026-09-23) is therefore to FLAG
 * it: the later section's write carries a `duplicate` annotation naming the section that already
 * holds the text, and the write itself is byte-for-byte what it would have been without the rule.
 * See `crossSectionDuplicates` for the rule, and why it — unlike the dedup above — may match
 * near-duplicates.
 */
import type { SpeakerRole } from '@arcaai/types';
import type { CompiledDocumentTemplate, CompiledResponseFormat } from '../../../document-template/document-template-compiler';
// TASK-1000 OD-7 — the ONE sentinel both planes must agree about. Imported rather than
// re-declared so the write guard below and `buildStructuredSummary`'s render guard can never
// drift apart; `document-shape-parser` imports only types, so this closes no cycle.
import { RUNNING_SUMMARY_TITLE } from '../document-shape-parser';
import type { LiveSummarySectionDto } from '../dto';
import type { SectionAnnotationDto } from './dto/section-patch.dto';
import { measuredVitalsOfThisVisit, vitalsAreHistory } from '../live-vitals-stated-today';
import {
  isExamSection,
  readingKeysOf,
  withoutEarlierRecordOnTodaysReadings,
  withoutRestatedReadings,
  withTodaysReadingsOnly,
} from './exam-vitals-guard';
import { allergySectionKey, missingAllergyLine } from './stated-allergies';

/** One section's contribution to a turn. Every field is optional — a quiet section says nothing. */
export interface TurnSection {
  /** Text to APPEND. */
  readonly addition?: string;
  /** Replacement body, admitted only with a `contradiction` (or on a section that is still empty). */
  readonly revision?: string;
  /** What in the NEW transcript contradicts the text being replaced. */
  readonly contradiction?: string;
}

/** A parsed turn, keyed by the compiled template's section keys. Absent key ⇒ nothing for it. */
export type ParsedTurn = Readonly<Record<string, TurnSection>>;

/** One section write this turn implies, in the shape `DocumentSectionStore.applyFlushPatch` takes. */
export interface TurnSectionWrite {
  readonly sectionKey: string;
  readonly title: string;
  readonly idx: number;
  readonly mode: 'append' | 'replace';
  /** The NEW PART for `append`; the whole new body for `replace`. */
  readonly content: string;
  readonly contradiction?: { readonly reason: string };
  /**
   * TASK-1001 (wave 2) — `duplicate` annotations for runs of THIS write that another section of
   * the same document already carries. Absent when there are none, so every write the rule does
   * not concern keeps its exact pre-existing shape.
   *
   * **Offsets index THIS WRITE's `content`** — for an `append`, the new part — not the section
   * body: only the store knows the body the append actually lands on, so it re-bases them
   * (`SectionWriteInput.contentAnnotations`). Nothing here changes `content`; a flag never drops,
   * alters, reorders or truncates text.
   */
  readonly duplicates?: readonly SectionAnnotationDto[];
}

export type TurnRefusalReason = 'revision-without-contradiction' | 'addition-already-present';

export interface TurnRefusal {
  readonly sectionKey: string;
  readonly reason: TurnRefusalReason;
}

export interface AppliedTurn {
  /** The note AFTER this turn, in the template's authored order — the publishable section list. */
  readonly sections: LiveSummarySectionDto[];
  /** Only the sections this turn actually changed. A quiet section produces no write. */
  readonly writes: TurnSectionWrite[];
  /** Refused contributions, for PHI-safe logging and the churn metric. */
  readonly refusals: TurnRefusal[];
  /** TASK-1001 — sentences dropped from additions because the section already held them. */
  readonly droppedSentenceCount: number;
  /**
   * TASK-1001 (wave 2) — runs this turn wrote that ANOTHER section already carries, turn-wide.
   * Counted per flagged run (one `duplicate` annotation each), never per sentence. Nothing was
   * dropped for them; this is the count `repetition_pressure` adds to its sum.
   */
  readonly crossSectionDuplicateCount: number;
  /**
   * TASK-1022 (D-GROUND) — sentences dropped from CURRENT-visit sections because only the reference
   * blocks (same-day earlier visit, test results) supported them. Absent when no grounding input was
   * supplied, so every caller that does not pass one keeps its exact pre-existing result shape.
   */
  readonly ungroundedSentenceCount?: number;
  /**
   * TASK-1076 item b — sentences dropped because they copied one stretch of the transcript in a
   * speaker's voice. Absent when no grounding input was supplied, like `ungroundedSentenceCount`.
   */
  readonly transcriptCopySentenceCount?: number;
}

/** TASK-1100 — one utterance of {@link TurnGrounding.utterances}: its words, label text and declared role. */
export interface SpokenUtterance {
  readonly text: string;
  readonly speaker?: string;
  readonly role?: SpeakerRole;
}

/**
 * TASK-1022 (D-GROUND) — what a turn may be grounded in, supplied by the flush that built its prompt.
 *
 * `transcript` is everything the encounter has said so far (the whole transcript, not this turn's
 * delta, plus any clinician context notes): a sentence supported there is grounded whatever else
 * supports it. The two reference blocks are the texts `buildTextUserPrompt` appends after the
 * "REFERENCE ONLY" line — the ones a small model was observed copying into today's sections.
 */
export interface TurnGrounding {
  readonly transcript: string;
  /** The `SAME-DAY EARLIER VISIT(S)` block's body. */
  readonly sameDayPrequel?: string;
  /** The `TEST RESULTS` block's body. */
  readonly testResults?: string;
  /** TASK-1074 items 2 + 5 — the client's `Recent Vitals` line (a dated clinic record, never today's exam). */
  readonly clinicVitals?: string;
  /** TASK-1074 item 5 — the `PREVIOUS CASE NOTES SUMMARY` block's body (dated clinic notes). */
  readonly previousVisits?: string;
  /**
   * TASK-1079 r17 lane L (f) — the encounter's utterances in order, each with the speaker the client
   * declared for its microphone (`speaker_label`). Absent when no utterance carries one; a turn is then
   * never judged by who spoke.
   *
   * TASK-1100 (OD-3) — `role` is the DECLARED {@link SpeakerRole} of the utterance (a member session's
   * `speakerRole`, or `setMetadata({ speaker_role })`). When present it is judged BEFORE the label text:
   * only `CLINICIAN` is the clinician, whatever the label says. `speaker` is then display text only.
   */
  readonly utterances?: ReadonlyArray<SpokenUtterance>;
}

/**
 * The strict `json_schema` a turn decodes against.
 *
 * Every section key is present and `required`, with optionality carried by NULLABILITY rather than
 * by absence from `required` — the same rule the document compiler documents, because dropping a
 * key from `required` under `strict: true` disables strict decoding instead of making the field
 * optional.
 */
export function buildTurnResponseFormat(compiled: CompiledDocumentTemplate): CompiledResponseFormat {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const properties: Record<string, unknown> = {};

  for (const key of compiled.sectionKeys) {
    properties[key] = {
      type: ['object', 'null'],
      additionalProperties: false,
      description: `New clinical text for "${titles.get(key) ?? key}" from THIS TURN's transcript. null if the new transcript said nothing about it.`,
      properties: {
        addition: {
          type: ['string', 'null'],
          description:
            "New clinical text to ADD to this section, written in the section's own voice. Never repeat text the section already contains. Never describe the note, the previous note, or what this update adds.",
        },
        revision: {
          type: ['string', 'null'],
          description:
            'The section rewritten as clinical text, ONLY when the new transcript contradicts what is already written. Requires `contradiction`. Never describe the note or the change.',
        },
        contradiction: {
          type: ['string', 'null'],
          description: 'What in the NEW transcript contradicts the text you are replacing. Required whenever `revision` is set.',
        },
      },
      required: ['addition', 'revision', 'contradiction'],
    };
  }

  return {
    type: 'json_schema',
    strict: true,
    json_schema: {
      // Deliberately the template's OWN title, not a decorated one: the committed tests assert the
      // tenant's shape reaches the provider, and a cosmetic rename would read as a contract change
      // where the contract is carried by the properties.
      title: compiled.title,
      type: 'object',
      additionalProperties: false,
      properties,
      required: [...compiled.sectionKeys],
    },
  };
}

/** The prose half of the contract, for the prompt. Kept beside the schema so the two cannot drift. */
export function turnInstruction(compiled: CompiledDocumentTemplate): string {
  return [
    '',
    '',
    'WHAT TO EMIT THIS TURN:',
    'For each section, write only the NEW clinical text — never the section as a whole:',
    '  • "addition": new text to ADD. This is the ordinary case. Never restate anything the section already contains.',
    '  • "revision" + "contradiction": the section rewritten, and what in the NEW transcript contradicts the text you are replacing. Use this ONLY for a genuine contradiction — a revision without a contradiction is discarded and your rewrite is lost.',
    "  • Write the clinical text itself, in the section's own voice, exactly as it should read in the note. Never describe the note, the previous note, or what this update adds — such sentences are discarded.",
    '  • null for a section the new transcript said nothing about. Most sections, most turns, are null.',
    `Sections, by key: ${compiled.sectionKeys.join(', ')}.`,
    'The note already written is shown to you for context only. Do not reproduce it: the text you already wrote is kept for you automatically, and a clinician is reading it as you write.',
  ].join('\n');
}

/** Strip a ```json fence, which models emit unprompted. */
function unfence(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('```')) return trimmed;
  return trimmed
    .replace(/^```[a-zA-Z]*\s*/, '')
    .replace(/```\s*$/, '')
    .trim();
}

/**
 * A serialisation artifact a model emits where the schema declares JSON `null`.
 *
 * Found by the live replay: `gemma-4-e2b-it-qat` answered `{"addition": "null"}` for sections it had
 * nothing to say about, and the fold appended that as prose — the persisted note literally read
 * `null` above the one real sentence. The accumulation invariant HELD throughout (it accumulated
 * `"null"` faithfully), which is exactly why the churn metric could not catch it.
 *
 * Deliberately NARROW — only a value whose ENTIRE trimmed text is one of these. `None` and `Nil`
 * are legitimate clinical shorthand; discarding those would lose real content, which is a worse
 * defect than the one this prevents. (TASK-1022: a whole-sentence `N/A` is dropped, but by the
 * separate placeholder guard in `asContent`, not here.)
 */
const JSON_NULL_SENTINELS: ReadonlySet<string> = new Set(['null', 'undefined']);

function asText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return JSON_NULL_SENTINELS.has(trimmed.toLowerCase()) ? undefined : trimmed;
}

/**
 * TASK-1022 — the section CONTENT a turn carries (`addition` / `revision`): `asText`, minus every
 * "nothing stated" placeholder sentence (see `withoutPlaceholderSentences`). `contradiction` is a
 * reason, not content, and keeps plain `asText`.
 */
function asContent(value: unknown, guidance: TemplateGuidance = NO_GUIDANCE, sectionKey?: string): string | undefined {
  const text = asText(value);
  if (text === undefined) return undefined;
  const kept = withoutPlaceholderSentences(withoutTemplateEchoes(text, guidance, sectionKey));
  return kept.length > 0 ? kept : undefined;
}

// =================================================================================================
// The template's own guidance is not content
// =================================================================================================

/**
 * What a template's section guidance looks like once echoed into a turn: every guidance line in its
 * comparison form, and every bracketed placeholder it declares (`[Clinician Name & Role]`).
 *
 * A live revisit draft read "Imaging: new vs. prior mammogram/US/MRI/PET-CT; neck US (nodule/bed,
 * nodes) with trend" and "Prepared By: [Clinician Name & Role], Signatories: [Co-signers & Dates]:
 * Not supplied." — the section's own guidance, copied as the patient's record. Matched against the
 * template's declared text only, so clinical text that merely shares words with it survives, and a
 * citation label (`[S3 E2]`) is never a declared placeholder.
 */
interface TemplateGuidance {
  lines: ReadonlySet<string>;
  placeholders: ReadonlySet<string>;
  /**
   * TASK-1073 — every guidance line AND every sentence of one, in {@link looseGuidanceForm}, across
   * ALL sections: a model runs two guidance lines into one paragraph, quotes one sentence of a longer
   * line, writes another section's guidance, or turns a `;` into a `,`.
   */
  sentences: ReadonlySet<string>;
  /** TASK-1074 item 3 — every section TITLE, in {@link looseGuidanceForm}: a section repeating a heading is not content. */
  titles: ReadonlySet<string>;
  /** TASK-1074 item 3 — every guidance line in {@link looseGuidanceForm}, three words or more, for the fragment match. */
  looseLines: readonly string[];
  /** TASK-1092 lane NOTE N6 — per section key, every word of that section's guidance in {@link looseGuidanceForm}. */
  sectionWords: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * TASK-1092 wave-6 lane B — every `;`-part of a guidance line that names alternatives with a slash
   * ("Drug/contrast allergies"), in {@link looseGuidanceForm}: what a model copies as a line's label.
   */
  slashLabels: ReadonlySet<string>;
}

const NO_GUIDANCE: TemplateGuidance = {
  lines: new Set(),
  placeholders: new Set(),
  sentences: new Set(),
  titles: new Set(),
  looseLines: [],
  sectionWords: new Map(),
  slashLabels: new Set(),
};

/** A guidance line shorter than this is a label ("Breast:"), not an echoable sentence. */
const MIN_GUIDANCE_LINE_CHARS = 12;
const BRACKET_PLACEHOLDER = /\[([^\]\d\n]{2,60})\]/g;
/** "…: Not supplied." — the tail a model hangs on an echoed guidance line. */
const NOT_SUPPLIED_TAIL =
  /\s*[:\-–—]\s*(?:not (?:yet )?(?:supplied|stated|mentioned|discussed|documented|recorded|provided|available|reported|specified)|n\/a|none)$/;
/** TASK-1073 — "… is not stated." — the same tail hung on with a verb instead of a colon. */
const IS_NOT_STATED_TAIL =
  /\s+(?:is|are|was|were|has not been|have not been)\s+(?:not\s+)?(?:yet\s+)?(?:supplied|stated|mentioned|discussed|documented|recorded|provided|available|reported|specified)$/;

function guidanceForm(line: string): string {
  return line
    .toLowerCase()
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[-*•–—]+|\d+[.)])\s*/, '')
    .replace(/[.;:,]+$/, '')
    .trim();
}

/**
 * TASK-1073 — the comparison form for a guidance SENTENCE: {@link guidanceForm} with every run of
 * punctuation and symbols read as one space, so "today; do not" and "today, do not" compare equal.
 * Letters and digits are untouched, so a sentence differing in a word or a number never matches.
 */
function looseGuidanceForm(text: string): string {
  return guidanceForm(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** A sentence's loose form with a "not stated" tail taken off (`: Not supplied`, `is not stated`). */
function looseSentenceForm(text: string): string {
  const form = guidanceForm(text);
  return looseGuidanceForm(form.replace(NOT_SUPPLIED_TAIL, '').replace(IS_NOT_STATED_TAIL, ''));
}

function templateGuidance(compiled: CompiledDocumentTemplate): TemplateGuidance {
  const lines = new Set<string>();
  const placeholders = new Set<string>();
  const sentences = new Set<string>();
  const titles = new Set<string>();
  const looseLines: string[] = [];
  const sectionWords = new Map<string, Set<string>>();
  const slashLabels = new Set<string>();
  const addSentence = (text: string) => {
    const loose = looseGuidanceForm(text);
    if (loose.length >= MIN_GUIDANCE_LINE_CHARS && loose.split(' ').length >= 3) sentences.add(loose);
  };
  for (const entry of compiled.checklist) {
    const title = looseGuidanceForm(entry.title ?? '');
    if (title.length > 0) titles.add(title);
    const instruction = entry.instruction ?? '';
    const words = new Set(
      looseGuidanceForm(instruction.replace(/\n/g, ' '))
        .split(' ')
        .filter((word) => word.length > 0),
    );
    if (entry.key && words.size > 0) sectionWords.set(entry.key, words);
    for (const line of instruction.split('\n')) {
      const form = guidanceForm(line);
      if (form.length >= MIN_GUIDANCE_LINE_CHARS) lines.add(form);
      const loose = looseGuidanceForm(line);
      if (loose.split(' ').length >= 3) looseLines.push(loose);
      addSentence(line);
      for (const sentence of splitSentences(line)) addSentence(sentence.text);
      for (const part of guidanceForm(line).split(';')) {
        const label = looseGuidanceForm(part);
        // A label is short: "Drug/contrast allergies", never a whole guidance sentence.
        if (/\p{L}\/\p{L}/u.test(part) && !/[()]/.test(part) && label.split(' ').length >= 2 && label.split(' ').length <= 4) slashLabels.add(label);
      }
    }
    for (const match of instruction.matchAll(BRACKET_PLACEHOLDER)) {
      if (/[a-z]{2}/i.test(match[1]!)) placeholders.add(match[1]!.trim().toLowerCase());
    }
  }
  return { lines, placeholders, sentences, titles, looseLines, sectionWords, slashLabels };
}

/**
 * TASK-1092 lane NOTE N6 — a sentence made of the SECTION's own guidance words (judged per sentence, so a
 * line that also carries a clinical sentence keeps it; a list line is one sentence). Round 17 run A
 * streamed five guidance lines of Personal & Reproductive History run into one sentence, the last cut
 * after its first clause ("…; Record a G-P-L-A string only if the clinician stated it or all four values
 * were given; never derive or complete it."): no exact guidance sentence matches it, and the abbreviation
 * rule needs every piece to be a six-word run. Words are compared in {@link looseGuidanceForm} (case and
 * punctuation ignored); `text` is an echo when {@link GUIDANCE_OVERLAP_SHARE} of its words or more are
 * words of the section's own guidance. Below {@link MIN_GUIDANCE_OVERLAP_WORDS} words a text is a label or
 * a short finding, never judged here. Only the section's own guidance counts, so a clinical sentence
 * that merely names a guidance topic ("Menstrual history is unremarkable, LMP last month.") stays.
 */
const GUIDANCE_OVERLAP_SHARE = 0.8;
const MIN_GUIDANCE_OVERLAP_WORDS = 4;

function isSectionGuidanceOverlap(text: string, guidance: TemplateGuidance, sectionKey: string | undefined): boolean {
  if (sectionKey === undefined) return false;
  const words = guidance.sectionWords.get(sectionKey);
  if (words === undefined) return false;
  const tokens = looseGuidanceForm(text)
    .split(' ')
    .filter((token) => token.length > 0);
  if (tokens.length < MIN_GUIDANCE_OVERLAP_WORDS) return false;
  return tokens.filter((token) => words.has(token)).length >= GUIDANCE_OVERLAP_SHARE * tokens.length;
}

/** A guidance FRAGMENT long enough to be one: the shortest run of a guidance line's words that is matched. */
const MIN_GUIDANCE_FRAGMENT_WORDS = 4;

/** `loose` is a guidance line, or its opening or closing run of words ({@link MIN_GUIDANCE_FRAGMENT_WORDS} or more). */
function isGuidanceFragment(loose: string, guidance: TemplateGuidance): boolean {
  if (loose.split(' ').length < MIN_GUIDANCE_FRAGMENT_WORDS) return false;
  return guidance.looseLines.some((line) => line === loose || line.startsWith(`${loose} `) || line.endsWith(` ${loose}`));
}

/**
 * TASK-1074 item 3 — `text` (a whole line, or a colon lead-in) is a section HEADING, alone or run into
 * a guidance fragment: "Follow-Up & Monitoring Strategy", or "Treatment History & Response
 * (chemo/hormonal/targeted), RAI doses, …; clinical/lab response and AEs" — the heading put in place of
 * the guidance line's own opening words ("Ongoing systemic therapy"). With `bareFragment`, a guidance
 * fragment with no heading in front of it counts too ("Management plan from this encounter:") — for a
 * LEAD-IN only, which a colon marks as a label rather than a clinical sentence.
 */
function isHeadingGuidanceEcho(text: string, guidance: TemplateGuidance, bareFragment: boolean): boolean {
  const loose = looseGuidanceForm(text);
  if (loose.length === 0) return false;
  if (guidance.titles.has(loose)) return true;
  for (const title of guidance.titles) {
    if (loose.startsWith(`${title} `) && isGuidanceFragment(loose.slice(title.length + 1), guidance)) return true;
  }
  return bareFragment && isGuidanceFragment(loose, guidance);
}

function isTemplateEcho(line: string, guidance: TemplateGuidance): boolean {
  for (const match of line.matchAll(BRACKET_PLACEHOLDER)) {
    if (guidance.placeholders.has(match[1]!.trim().toLowerCase())) return true;
  }
  const form = guidanceForm(line);
  if (form.length === 0) return false;
  return (
    guidance.lines.has(form) || guidance.lines.has(guidanceForm(form.replace(NOT_SUPPLIED_TAIL, ''))) || isHeadingGuidanceEcho(line, guidance, false)
  );
}

/** A list marker a line opens with (kept when an echoed lead-in is taken off it). */
const LIST_MARKER = /^\s*(?:[-*•]|\d+[.)])\s+/;

/**
 * `line` without a guidance line used as its lead-in — "Time elapsed and interim events (…): The
 * previous visit was …" → "The previous visit was …" (TASK-1068 D-2) — or `line` itself. Only a lead-in
 * that IS a guidance line of the template, closed by a colon, is taken off; the list marker stays.
 *
 * TASK-1092 wave-5 lane C — or SEVERAL of the section's guidance lines run together as one lead-in (e2e
 * r19 rerun, encounter 1: "Current medications (name, dose, route, frequency, duration),
 * adherence/tolerance; Drug/contrast allergies; reactions - Metformin 500 mg BD."): no single guidance
 * line matches it, and the whole sentence is only ~76% guidance words, under the
 * {@link GUIDANCE_OVERLAP_SHARE} sentence rule. A lead-in of {@link MIN_GUIDANCE_LEAD_WORDS} words or
 * more that is itself the section's guidance by that share goes; the clinical tail stays. A short label
 * ("Current medications:") is never judged here.
 */
const MIN_GUIDANCE_LEAD_WORDS = 6;

function withoutEchoedLeadIn(line: string, guidance: TemplateGuidance, sectionKey?: string): string {
  const marker = LIST_MARKER.exec(line)?.[0] ?? '';
  const body = line.slice(marker.length);
  // TASK-1077 item 5 — a spaced dash closes a lead-in as a colon does ("Time elapsed … (…) - 1 minute").
  for (const separator of body.matchAll(/:|\s[-–—]\s/g)) {
    const rest = body.slice(separator.index + separator[0].length).trim();
    const lead = body.slice(0, separator.index);
    if (
      rest.length > 0 &&
      (guidance.lines.has(guidanceForm(lead)) ||
        isHeadingGuidanceEcho(lead, guidance, true) ||
        (looseGuidanceForm(lead).split(' ').length >= MIN_GUIDANCE_LEAD_WORDS && isSectionGuidanceOverlap(lead, guidance, sectionKey)))
    )
      return `${marker.trimStart()}${rest}`;
    // TASK-1092 wave-6 lane B (e2e r20) — "- Drug/contrast allergies: Penicillin with a rash.": the
    // guidance's own alternatives used as the label. The clinical part stays under what is left of the
    // label once the slashed alternatives go ("Allergies:"), or under no label when nothing specific is
    // left ("Tobacco/alcohol use:" → the statement alone).
    if (rest.length > 0 && separator[0] === ':' && guidance.slashLabels.has(looseGuidanceForm(lead))) {
      const remaining = lead
        .split(/\s+/)
        .filter((word) => !/\p{L}\/\p{L}/u.test(word))
        .join(' ')
        .trim();
      const specific = /\p{L}{5,}/u.test(remaining);
      return `${marker.trimStart()}${specific ? `${capitalised(remaining)}: ` : ''}${specific ? rest : capitalised(rest)}`;
    }
  }
  return line;
}

/** `text` without the lines (and lead-ins) that echo the template's guidance; `text` itself when there are none. */
function withoutTemplateEchoes(text: string, guidance: TemplateGuidance, sectionKey?: string): string {
  if (guidance.lines.size === 0 && guidance.placeholders.size === 0 && guidance.titles.size === 0) return text;
  const lines = text.split('\n');
  const kept = lines
    .filter((line) => !isTemplateEcho(line, guidance))
    // TASK-1074 — whole guidance sentences first (a lead-in taken off first would leave the rest of a
    // guidance line that no longer matches), then a lead-in, then the sentences of what is left.
    .map((line) => {
      const sentences = withoutEchoedSentences(line, guidance, sectionKey);
      return sentences === null ? null : withoutEchoedSentences(withoutEchoedLeadIn(sentences, guidance, sectionKey), guidance, sectionKey);
    })
    .filter((line): line is string => line !== null);
  if (kept.length === lines.length && kept.every((line, index) => line === lines[index])) return text;
  return kept.join('\n').trim();
}

/**
 * TASK-1092 N6 — a guidance line the model ABBREVIATED. Live: "Menstrual history (menarche, LMP, cycle
 * regularity…); Record a G-P-L-A string only if the clinician stated it…" — two guidance lines, each cut
 * short with an ellipsis, so no exact sentence of the template matches it.
 *
 * `text` is split where the model cut (`…`, `...`, `;`); it is an echo only when EVERY piece is a run of
 * words out of a single guidance line:
 *
 * - a piece of {@link MIN_GUIDANCE_RUN_WORDS} or more words anywhere inside a guidance line, or
 * - a piece of three or more words that OPENS a guidance line, when the sentence carries an ellipsis
 *   (the cut-short marker is the evidence that this is a truncation and not a short clinical remark).
 *
 * A sentence carrying a digit is never matched here — a dose, a date or a value is clinical, and an
 * exact guidance sentence is already handled by {@link TemplateGuidance.sentences}. Loose forms only
 * drop punctuation and case, so a sentence with one different word is not a run and stays.
 */
const MIN_GUIDANCE_RUN_WORDS = 6;
const MIN_GUIDANCE_PREFIX_WORDS = 3;

function isAbbreviatedGuidance(text: string, guidance: TemplateGuidance): boolean {
  if (guidance.looseLines.length === 0 || /\d/.test(text)) return false;
  const truncated = /…|\.{3}/.test(text);
  const pieces = text
    .split(/…|\.{3}|;/)
    .map((piece) => looseGuidanceForm(piece))
    .filter((piece) => piece.length > 0);
  if (pieces.length === 0) return false;
  return pieces.every((piece) => {
    const words = piece.split(' ').length;
    if (words >= MIN_GUIDANCE_RUN_WORDS) return guidance.looseLines.some((line) => ` ${line} `.includes(` ${piece} `));
    return truncated && words >= MIN_GUIDANCE_PREFIX_WORDS && guidance.looseLines.some((line) => line.startsWith(`${piece} `));
  });
}

/**
 * TASK-1073 — `line` without the SENTENCES that echo a guidance sentence of any section (see
 * {@link TemplateGuidance.sentences}); `line` itself when there are none, `null` when nothing else
 * is left. The other sentences stay verbatim, in order, and a list marker the line opened with stays
 * on what is left of it.
 */
function withoutEchoedSentences(line: string, guidance: TemplateGuidance, sectionKey?: string): string | null {
  if (guidance.sentences.size === 0) return line;
  const sentences = splitSentences(line);
  const echoed = sentences.map(
    (sentence) =>
      guidance.sentences.has(looseSentenceForm(sentence.text)) ||
      isAbbreviatedGuidance(sentence.text, guidance) ||
      isSectionGuidanceOverlap(sentence.text, guidance, sectionKey),
  );
  if (!echoed.includes(true)) return line;
  const rest = sentences.filter((_, index) => !echoed[index]);
  if (rest.length === 0) return null;
  const marker = echoed[0] ? (LIST_MARKER.exec(line)?.[0].trimStart() ?? '') : '';
  return `${marker}${rest.map((sentence) => `${sentence.text}${sentence.separator}`).join('')}`.trimEnd();
}

/**
 * Parse a turn. `null` means "this was not a turn document" — the caller falls back, exactly as it
 * already does when `parseDocumentJson` returns null.
 *
 * A turn naming NO section the template declares is `null` rather than an empty turn: that is an
 * output written against some other contract, and treating it as "nothing to add" would silently
 * discard a whole generation.
 */
export function parseTurnJson(raw: string, compiled: CompiledDocumentTemplate): ParsedTurn | null {
  if (!raw || raw.trim().length === 0) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(unfence(raw));
  } catch {
    return null;
  }
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) return null;

  const record = decoded as Record<string, unknown>;
  const turn: Record<string, TurnSection> = {};
  const guidance = templateGuidance(compiled);
  let sawDeclaredKey = false;

  for (const key of compiled.sectionKeys) {
    if (!(key in record)) continue;
    const value = record[key];
    // A STRING under a section key is the DOCUMENT contract — "here is the whole section" — not a
    // turn. Answering `null` here sends it to the whole-document degrade, which is correct and
    // lossless. Reading it as a turn instead would see every section contributing nothing and
    // publish an EMPTY note, silently discarding the generation. `null` is NOT such a signal: a
    // turn legitimately says null for a section the transcript did not touch, and a turn in which
    // every section is null is simply a quiet turn.
    if (typeof value === 'string') return null;
    sawDeclaredKey = true;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;

    const entry = value as Record<string, unknown>;
    const section: TurnSection = {
      ...(asContent(entry.addition, guidance, key) ? { addition: asContent(entry.addition, guidance, key)! } : {}),
      ...(asContent(entry.revision, guidance, key) ? { revision: asContent(entry.revision, guidance, key)! } : {}),
      ...(asText(entry.contradiction) ? { contradiction: asText(entry.contradiction)! } : {}),
    };
    if (Object.keys(section).length > 0) turn[key] = section;
  }

  return sawDeclaredKey ? turn : null;
}

/**
 * The DEGRADE path: treat a WHOLE-DOCUMENT output as a turn.
 *
 * Not every provider honours `response_format` — Ollama ignores it by design, which is why the
 * flush already carries a prose parser as its final fallback. Such a provider, asked for a turn,
 * may still answer with the whole document. Rather than discard the generation (the clinician
 * would see nothing) or mis-read it as additions (the note would double), this reproduces the
 * PRE-TASK-939 behaviour exactly: every non-empty section becomes a `replace`.
 *
 * The caller must record that it took this path. It is the old behaviour — the clinician sees the
 * whole note rewritten — so a tenant sitting on it permanently is a finding, not a detail, and the
 * churn metric is what surfaces it.
 *
 * An empty section emits NO write, so a provider that omits a section cannot blank one the note
 * already has. (The store would refuse that anyway as `deletion-without-contradiction`; not
 * issuing the write keeps the refusal out of the log when there is nothing to refuse.)
 */
export function wholeDocumentAsTurn(
  input: readonly LiveSummarySectionDto[],
  compiled: CompiledDocumentTemplate,
  grounding?: TurnGrounding,
): AppliedTurn {
  // TASK-1092 lane N2 — the template's own guidance echoed into a section is not content on this path
  // either (the turn path drops it in `parseTurnJson`); judged per section, as there, by its key.
  const guidance = templateGuidance(compiled);
  const echoFree = input.map((section, idx) =>
    section.title.trim() === RUNNING_SUMMARY_TITLE
      ? section
      : { ...section, content: withoutTemplateEchoes(section.content ?? '', guidance, compiled.sectionKeys[idx]) },
  );
  // TASK-1077 — with the turn's grounding, each section's body gets the turn path's own body hygiene
  // (transcript copies, placeholders / change-narration, clinic-record labels, each sentence once):
  // a degraded flush is still a live-note write, and none of those guards reached it before.
  const parsed = grounding
    ? echoFree.map((section, idx) =>
        section.title.trim() === RUNNING_SUMMARY_TITLE
          ? section
          : {
              ...section,
              content: degradedSectionBody(
                section.content ?? '',
                grounding,
                isExamSection(compiled.sectionKeys[idx] ?? section.title, section.title),
              ),
            },
      )
    : echoFree;
  // The parsed list is passed through VERBATIM rather than re-keyed onto `sectionKeys`. The prose
  // parser has its own fallback — a single `Running Summary` section carrying the whole output when
  // no heading matched — and re-keying would silently discard it, publishing an empty note for a
  // generation that actually said something. Positional key derivation (with a title-slug fallback)
  // is exactly what `publishSectionPatches` did before this ticket, so the degrade is faithful.
  const writes: TurnSectionWrite[] = [];

  for (const [idx, section] of parsed.entries()) {
    const content = section.content ?? '';
    if (content.trim().length === 0) continue;
    // TASK-1000 OD-7 — the parser's fallback is NOT a section, so it never becomes a write.
    //
    // `parseDocumentSections` answers `[{ title: RUNNING_SUMMARY_TITLE, content: <all of it> }]`
    // when fewer than two headings matched: a note whose partition is UNKNOWN. Keying that
    // POSITIONALLY onto `sectionKeys[0]` labels an arbitrary blob as the template's first
    // clinical section — which is how a truncated JSON turn document became one consultation's
    // `patient_demographics`. It still passes through on `sections` below, so the running-summary
    // view keeps rendering it for the provider this degrade path exists for (one that ignores
    // `response_format` and answers in prose); it simply never overwrites a clinical section.
    //
    // `buildStructuredSummary` makes the same guard for the same sentinel, and for the same
    // reason — this is that rule applied to the WRITE plane rather than the render plane.
    if (section.title.trim() === RUNNING_SUMMARY_TITLE) continue;
    const sectionKey = compiled.sectionKeys[idx] ?? section.title.toLowerCase().replace(/[^a-z0-9_]+/g, '_');
    writes.push({ sectionKey, title: section.title, idx, mode: 'replace', content });
  }

  // `droppedSentenceCount` is 0 by construction, not by omission: this path emits `replace` writes,
  // which overwrite rather than accumulate, so there is nothing for sentence dedup to protect.
  // `crossSectionDuplicateCount` is 0 for the same reason: the cross-section flag concerns text a
  // TURN appends (or first writes). A whole-document degrade rewrites every section each flush, so
  // flagging it would re-flag the entire note on every turn and measure the degrade, not a repeat.
  return { sections: [...parsed], writes, refusals: [], droppedSentenceCount: 0, crossSectionDuplicateCount: 0 };
}

/** TASK-1077 — one degraded section body through the turn path's body hygiene (see `wholeDocumentAsTurn`). */
function degradedSectionBody(content: string, grounding: TurnGrounding, exam: boolean): string {
  if (content.trim().length === 0) return content;
  const single: ParsedTurn = { body: { addition: content } };
  const hygienic = withoutPlaceholders(withoutTranscriptCopies(cleanTurn(single), grounding.transcript).turn);
  const tidy = exam ? hygienic : withClinicRecordLabels(hygienic, grounding);
  return withoutSentencesAlreadyPresent('', tidy.body?.addition ?? '').text;
}

/**
 * Resolve the prior body of each section.
 *
 * `LiveSummarySectionDto` carries a TITLE and no key, and `publishSectionPatches` already pairs the
 * two POSITIONALLY (`sectionKeys[idx]`), so index is the primary alignment. It is only valid when
 * the lengths agree — a prior note that fell back to the single "Running Summary" section does not
 * align with a four-section template — so a mismatch matches on title instead and otherwise treats
 * the section as empty. Guessing would silently attribute one section's text to another.
 */
function priorByKey(prior: readonly LiveSummarySectionDto[], compiled: CompiledDocumentTemplate): Map<string, string> {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const aligned = prior.length === compiled.sectionKeys.length;
  const byTitle = new Map(prior.map((section) => [section.title.trim().toLowerCase(), section.content ?? '']));

  return new Map(
    compiled.sectionKeys.map((key, idx) => {
      if (aligned) return [key, prior[idx]?.content ?? ''];
      const title = (titles.get(key) ?? key).trim().toLowerCase();
      return [key, byTitle.get(title) ?? ''];
    }),
  );
}

/** TASK-1001 — what ends a sentence. `…` is included because models emit it where they elide. */
const SENTENCE_TERMINATORS: ReadonlySet<string> = new Set(['.', '!', '?', '…']);

/** Non-global on purpose: a `g` regex carries `lastIndex` between `.test()` calls. */
const WHITESPACE = /\s/;

/**
 * TASK-1076 item f — abbreviations whose `.` does not end a sentence when the line continues: the
 * drug forms of an Indian clinic medication list (`T.`, `Tab.`, `Cap.`, `Inj.`, `Syp.`) and titles.
 * Compared case-insensitively, except the single letter, which must be the capital `T`.
 */
const NON_TERMINAL_ABBREVIATIONS: ReadonlySet<string> = new Set([
  'tab',
  'tabs',
  'cap',
  'caps',
  'inj',
  'syp',
  'syr',
  'oint',
  'dr',
  'mr',
  'mrs',
  'ms',
  'vs',
]);
const LETTER = /[\p{L}\p{M}]/u;

/** Whether the `.` at `dot` closes a non-terminal abbreviation that the same line continues after. */
function isNonTerminalAbbreviation(body: string, dot: number): boolean {
  let wordStart = dot;
  while (wordStart > 0 && LETTER.test(body[wordStart - 1]!)) wordStart -= 1;
  if (wordStart === dot) return false;
  // `e.T.` / `x.Dr.` — glued to a previous token is not the abbreviation.
  if (wordStart > 0 && !/[\s,;:(\[/-]/.test(body[wordStart - 1]!)) return false;
  const word = body.slice(wordStart, dot);
  if (word !== 'T' && !NON_TERMINAL_ABBREVIATIONS.has(word.toLowerCase())) return false;
  // Continued on the SAME line: horizontal whitespace, then something that is not a line break.
  let at = dot + 1;
  if (at >= body.length || (body[at] !== ' ' && body[at] !== '\t')) return false;
  while (at < body.length && (body[at] === ' ' || body[at] === '\t')) at += 1;
  return at < body.length && body[at] !== '\n' && body[at] !== '\r';
}

interface Sentence {
  /** The sentence EXACTLY as written (trimmed). Never the normalised form — that is comparison-only. */
  readonly text: string;
  /** The whitespace that followed it, so the survivors re-join in the author's own layout. */
  readonly separator: string;
  /**
   * TASK-1001 (wave 2) — where `text` sits in the body that was split: `body.slice(start, end)`
   * is `text`, exactly. The cross-section flag needs it to address a span; the dedup ignores it.
   */
  readonly start: number;
  readonly end: number;
}

/**
 * Split a body into sentences.
 *
 * Two boundary rules, and the second one is the load-bearing one:
 *
 * 1. **A line break always ends a sentence**, whatever punctuation it carries. Storage joins blocks
 *    with `\n\n`, and a clinical line ("Inj ATG 5 mg IV") frequently carries no terminator at all —
 *    without this rule a stored block and the same block restated inline would not compare equal.
 * 2. **A terminator ends a sentence only when whitespace, or the end of the body, follows it.** That
 *    single condition IS the decimal rule: in `1.05 ng/mL` and `488.2 IU/mL` the `.` is followed by
 *    a DIGIT, so it is never a boundary. It matters twice over — a splitter that shattered
 *    `Serum TSH 1.05 ng/mL.` into `Serum TSH 1.` and `05 ng/mL.` would then drop the first fragment
 *    as "already present" and append a bare `50 ng/mL.` to the note, losing the analyte and turning
 *    a dedup into a data-corruption bug.
 *
 * 3. **A clinical abbreviation is not a boundary** (TASK-1076 item f) when more text follows it on the
 *    same line: `T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG` is ONE sentence. Without this rule every
 *    `T.` of a clinic medication list became a one-word sentence of its own, and the cross-section
 *    `duplicate` flag — which builds runs out of eligible sentences only — started its span AFTER
 *    the `T.`, so the client drew "Also in Treatment History" between `T.` and `NEBICARD`. The list
 *    ({@link NON_TERMINAL_ABBREVIATIONS}) is closed and short: drug forms and titles only. At the
 *    end of a line or of the body the abbreviation still ends the sentence.
 *
 * A one-word sentence is still never eligible to be dropped (`withoutSentencesAlreadyPresent`), so
 * an abbreviation the list does not know can at worst split, never be deleted.
 */
function splitSentences(body: string): Sentence[] {
  const sentences: Sentence[] = [];
  let start = 0;
  let cursor = 0;

  const whitespaceRunEnd = (from: number): number => {
    let at = from;
    while (at < body.length && WHITESPACE.test(body[at]!)) at += 1;
    return at;
  };

  const take = (end: number, separatorEnd: number): void => {
    const raw = body.slice(start, end);
    const text = raw.trim();
    if (text.length > 0) {
      // `trim()` removes the same leading whitespace `trimStart()` does, so this is where `text`
      // begins inside `body`.
      const textStart = start + (raw.length - raw.trimStart().length);
      sentences.push({ text, separator: body.slice(end, separatorEnd), start: textStart, end: textStart + text.length });
    }
    start = separatorEnd;
  };

  while (cursor < body.length) {
    const char = body[cursor]!;

    if (char === '\n' || char === '\r') {
      const separatorEnd = whitespaceRunEnd(cursor);
      take(cursor, separatorEnd);
      cursor = separatorEnd;
      continue;
    }

    if (SENTENCE_TERMINATORS.has(char)) {
      let end = cursor;
      while (end < body.length && SENTENCE_TERMINATORS.has(body[end]!)) end += 1;
      if (char === '.' && end === cursor + 1 && isNonTerminalAbbreviation(body, cursor)) {
        cursor = end;
        continue;
      }
      if (end >= body.length || WHITESPACE.test(body[end]!)) {
        const separatorEnd = whitespaceRunEnd(end);
        take(end, separatorEnd);
        cursor = separatorEnd;
      } else {
        cursor = end;
      }
      continue;
    }

    cursor += 1;
  }

  if (start < body.length) take(body.length, body.length);
  return sentences;
}

/**
 * The comparison key. Lowercase, ALL whitespace removed, trailing sentence punctuation stripped.
 *
 * That is exactly enough to equate the observed duplicates — `tg, atg` with `tg,atg`, `1000mg` with
 * `1000 mg`, a block restated with a different line break — and no more. Digits are untouched, so
 * `1000mg` and `100mg` normalise apart and the dose-change case is NEW text, not a duplicate.
 */
function normaliseForComparison(sentence: string): string {
  return (
    sentence
      // TASK-1074 item 4 — a bulleted restatement ("- X") is the same sentence as "X".
      .replace(/^\s*(?:[-*•–—]+|\d+[.)])\s+/, '')
      .toLowerCase()
      .replace(/\s+/g, '')
      .replace(/[.!?…]+$/, '')
  );
}

/**
 * The two-word rule, stated ONCE: a sentence is eligible when it has at least two words and
 * something left after normalisation. The dedup may DROP only an eligible sentence (see the
 * reasoning in `withoutSentencesAlreadyPresent`); the cross-section flag builds its runs out of
 * eligible sentences only, so a lone `Inj.` can neither be deleted nor make a run.
 */
function isEligibleSentence(text: string): boolean {
  return WHITESPACE.test(text) && normaliseForComparison(text).length > 0;
}

/**
 * TASK-1076 item a — a comparison form that KEEPS word boundaries: bullet off, markdown emphasis off,
 * lowercase, whitespace collapsed, trailing sentence punctuation (and a trailing `,;:`) off.
 */
function spacedForm(sentence: string): string {
  return stripMarkdownEmphasis(sentence)
    .replace(/^\s*(?:[-*•–—]+|\d+[.)])\s+/, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.!?…,;:]+$/, '');
}

/** The cut-off-repeat rule's floor: a prefix this short is too generic to call a repeat. */
const CUT_OFF_REPEAT_MIN_WORDS = 3;
const CUT_OFF_REPEAT_MIN_CHARS = 15;
const ALPHANUMERIC = /[\p{L}\p{N}]/u;

/**
 * TASK-1076 item a — `sentence` is a CUT-OFF repeat when it is a word-boundary PREFIX of a sentence
 * the section already holds. A reattached / replayed turn re-wrote a paragraph the section had, cut
 * off part-way ("… Creatinine, Serum of 0.81 mg/dL (on 18/06/2025)." against the same list going on
 * to the liver panel), and the exact-key dedup could not see it.
 *
 * Exact text only, never similarity (OD-5): everything the prefix says, the section already says in
 * the same words. A number is never truncated into a match — `metformin 100 mg` is not a prefix of
 * `metformin 1000 mg` (the next character is a digit) and `hba1c of 6` is not one of `hba1c of 6.2`
 * (a `.`/`,` followed by a digit continues the number). An EXTENSION of a held sentence is new text
 * and is kept, because only the shorter side may be dropped.
 */
function isCutOffRepeat(sentence: string, held: readonly string[]): boolean {
  const candidate = spacedForm(sentence);
  if (candidate.length < CUT_OFF_REPEAT_MIN_CHARS || candidate.split(' ').length < CUT_OFF_REPEAT_MIN_WORDS) return false;
  return held.some((form) => {
    if (form.length <= candidate.length || !form.startsWith(candidate)) return false;
    const next = form[candidate.length]!;
    if (ALPHANUMERIC.test(next)) return false;
    return !((next === '.' || next === ',') && /\p{N}/u.test(form[candidate.length + 1] ?? ''));
  });
}

/**
 * TASK-1077 item 2 — the WORDING key: the sentence's words and numbers in order, with the articles
 * dropped, `is/was/are/were` read as one word, punctuation ignored and a clinic-record label
 * (`From the clinic record (…):`) taken off. e2e r6 L3 (B after reload) wrote one ECG/troponin finding
 * four times in one section — "troponin" / "the troponin", "was 12" / "is 12", with and without its
 * comma or full stop — and the follow-up paragraph once with punctuation and once without. Every word
 * that carries content (a negation, a drug, a number) is kept, so `troponin was 14` and `is not better`
 * still key apart.
 */
const WORDING_KEY_DROPPED: ReadonlySet<string> = new Set(['the', 'a', 'an']);
const WORDING_KEY_COPULA: ReadonlySet<string> = new Set(['is', 'was', 'are', 'were']);
const CLINIC_RECORD_LABEL = 'Earlier record';
const CLINIC_RECORD_LABEL_LEAD = /^\s*(?:[-*•–—]+\s*)?(?:from the clinic record|clinic record|earlier record)(?:\s*\([^)]*\))?\s*[:\-–—]\s*/i;

function wordingTokens(sentence: string): string[] {
  const text = stripMarkdownEmphasis(sentence).replace(CLINIC_RECORD_LABEL_LEAD, '');
  return (text.toLowerCase().match(MATCH_TOKEN) ?? [])
    .filter((token) => !WORDING_KEY_DROPPED.has(token))
    .map((token) => (WORDING_KEY_COPULA.has(token) ? 'be' : token));
}

/** A held sentence takes part in the run-together rule only from this many wording tokens up. */
const RUN_TOGETHER_MIN_TOKENS = 3;

/**
 * TASK-1077 item 2 — `tokens` is two or more held sentences run together without the full stop between
 * them ("ECG … which is normal The tightness is a bit better today."): every token is consumed, left
 * to right, by whole held sentences of {@link RUN_TOGETHER_MIN_TOKENS} tokens or more.
 */
function isRunTogetherRepeat(tokens: readonly string[], held: ReadonlySet<string>): boolean {
  if (tokens.length < RUN_TOGETHER_MIN_TOKENS * 2) return false;
  const reach = new Array<boolean>(tokens.length + 1).fill(false);
  reach[0] = true;
  for (let from = 0; from < tokens.length; from += 1) {
    if (!reach[from]) continue;
    for (let to = from + RUN_TOGETHER_MIN_TOKENS; to <= tokens.length; to += 1) {
      if (!reach[to] && held.has(tokens.slice(from, to).join(' '))) reach[to] = true;
    }
  }
  return reach[tokens.length]!;
}

/** TASK-1078 V-1 — a refused rewrite counts as KEEPING the section when it repeats this share of its sentences. */
const REFUSED_REWRITE_KEPT_SHARE = 0.5;
const SPOKEN_NUMBER: Readonly<Record<string, string>> = Object.fromEntries(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'
    .split(' ')
    .map((word, value) => [word, String(value)]),
);

/** Comparison only: "four weeks" and "4 weeks" are the same words. */
function withSpokenNumbersAsDigits(text: string): string {
  return text.replace(/\b[a-z]+\b/gi, (word) => SPOKEN_NUMBER[word.toLowerCase()] ?? word);
}

/**
 * TASK-1078 V-1 — the sentences a refused rewrite (`revision` with no `contradiction`) ADDS to `before`.
 *
 * e2e r7 L2 enc 2: the live note froze at 368 characters; every later flush was refused (16 refused
 * rewrites in one turn) because the small model answered each section by rewriting it — the old text
 * plus the new — without a contradiction, and the guard dropped the rewrite whole, new sentences
 * included. The guard still stands (the stored text is never replaced), but when the rewrite KEEPS the
 * section — repeats at least {@link REFUSED_REWRITE_KEPT_SHARE} of its sentences by the cross-section
 * flag's measure — what it adds is new content: a sentence that matches no stored sentence and whose
 * words and numbers the stored text does not already carry (`tokensSupportedBy`, spoken numbers read as
 * digits). A rewrite that only rewords the section keeps nothing of it, and adds nothing.
 */
function newSentencesOfRefusedRewrite(before: string, revision: string): string {
  const prior = splitSentences(before)
    .filter((sentence) => isEligibleSentence(sentence.text))
    .map((sentence) => matchForm(withSpokenNumbersAsDigits(sentence.text)));
  if (prior.length === 0) return '';
  const sentences = splitSentences(revision);
  const forms = sentences.map((sentence) => matchForm(withSpokenNumbersAsDigits(sentence.text)));
  const kept = prior.filter((form) => forms.some((candidate) => sentencesMatch(form, candidate))).length;
  if (kept / prior.length < REFUSED_REWRITE_KEPT_SHARE) return '';
  const priorTokens = new Set(contentTokens(withSpokenNumbersAsDigits(before)));
  return sentences
    .filter(
      (sentence, index) =>
        isEligibleSentence(sentence.text) &&
        !prior.some((form) => sentencesMatch(form, forms[index]!)) &&
        !tokensSupportedBy(contentTokens(withSpokenNumbersAsDigits(sentence.text)), priorTokens),
    )
    .map((sentence) => `${sentence.text}${sentence.separator}`)
    .join('')
    .trim();
}

/**
 * TASK-1079 item 3 (e2e r8 enc 2) — a NEAR repeat: the plan sentence written three times in three
 * wordings ("Increase Metformin to 1000 mg …" / "Metformin increased to 1000 mg …" / "Increasing …").
 * The exact, cut-off and wording keys cannot see a reworded sentence. A candidate is dropped only when
 * a held sentence already carries everything it says: at least {@link NEAR_REPEAT_MIN_TOKENS} content
 * stems, every stem of it in the held sentence (bar a filler word — a changed word such as
 * right/left or better/worse is a substitution, and new text), every number in the held sentence,
 * and no negation the held sentence lacks. A changed dose, a changed number or a negation is new text,
 * and an EXTENSION of a held sentence (more content than it holds) is kept — only the shorter side drops.
 */
const NEAR_REPEAT_MIN_TOKENS = 4;
/** Stems a restatement may add or drop without changing what the sentence says. */
const NEAR_REPEAT_FILLER: ReadonlySet<string> = new Set(['also', 'now', 'currently', 'today', 'again', 'then', 'just', 'will', 'please', 'patient']);
const NEAR_REPEAT_NEGATION: ReadonlySet<string> = new Set([
  'no',
  'not',
  'none',
  'nil',
  'never',
  'without',
  'denies',
  'denied',
  'cannot',
  'stop',
  'stopped',
  'discontinue',
  'discontinued',
]);

interface NearForm {
  readonly stems: ReadonlySet<string>;
  readonly numbers: ReadonlySet<string>;
  readonly negations: ReadonlySet<string>;
}

function nearStem(token: string): string {
  return token.length > 4 ? token.replace(/(?:ing|ed|es|s|e|d)$/, '') : token;
}

function nearForm(sentence: string): NearForm {
  const all = stripMarkdownEmphasis(sentence).replace(CLINIC_RECORD_LABEL_LEAD, '').toLowerCase().match(MATCH_TOKEN) ?? [];
  const content = contentTokens(all.join(' '));
  return {
    stems: new Set(content.filter((token) => !NUMBER_TOKEN.test(token)).map(nearStem)),
    numbers: new Set(content.filter((token) => NUMBER_TOKEN.test(token))),
    negations: new Set(all.filter((token) => NEAR_REPEAT_NEGATION.has(token))),
  };
}

/**
 * TASK-1092 lane N2 (F9 d) — the verbs a model puts in front of the same remark ("Patient reports being a
 * bit tired." / "Patient reports feeling a bit tired."): how it was reported, not what. Ignored only by
 * the complaint-repeat rule of {@link withSentencesInBestSection}.
 */
const REPORTING_VERB_FILLER: ReadonlySet<string> = new Set(
  (
    'feel feeling feels seem seems report reports reported describe describes described complain complains complained ' +
    'mention mentions mentioned state states stated say says said experience experiences experienced'
  )
    .split(' ')
    .map(nearStem),
);

function isNearRepeat(candidate: NearForm, held: readonly NearForm[], extraFiller: ReadonlySet<string> = new Set()): boolean {
  if (candidate.stems.size + candidate.numbers.size < NEAR_REPEAT_MIN_TOKENS) return false;
  return held.some((form) => {
    if (![...candidate.numbers].every((number) => form.numbers.has(number))) return false;
    if (![...candidate.negations].every((word) => form.negations.has(word))) return false;
    const added = [...candidate.stems].filter((stem) => !form.stems.has(stem) && !NEAR_REPEAT_FILLER.has(stem) && !extraFiller.has(stem));
    return candidate.stems.size > 0 && added.length === 0 && form.negations.size <= candidate.negations.size;
  });
}

interface DedupedAddition {
  /** The surviving sentences, in their ORIGINAL text and original order. Empty ⇒ nothing is new. */
  readonly text: string;
  readonly dropped: number;
}

/** TASK-1001 OD-5 — drop from `addition` the sentences `before` already holds. */
function withoutSentencesAlreadyPresent(before: string, addition: string): DedupedAddition {
  const sentences = splitSentences(addition);

  // The pre-TASK-1001 whole-addition guard, KEPT as a floor rather than replaced. It covers the one
  // case sentence dedup deliberately declines to: an addition that is a single token already
  // written verbatim (see the two-word rule below).
  if (before.includes(addition)) return { text: '', dropped: sentences.length };

  const priorSentences = splitSentences(before);
  const present = new Set(priorSentences.map((sentence) => normaliseForComparison(sentence.text)).filter((key) => key.length > 0));
  // TASK-1076 item a — the spaced forms, for the cut-off-repeat rule (`isCutOffRepeat`).
  const presentSpaced = priorSentences.map((sentence) => spacedForm(sentence.text));
  // TASK-1077 item 2 — the wording keys (see `wordingTokens`), two words or more.
  const presentWording = new Set(
    priorSentences.map((sentence) => wordingTokens(sentence.text)).flatMap((tokens) => (tokens.length >= 2 ? [tokens.join(' ')] : [])),
  );
  // TASK-1079 item 3 — the near forms (see `isNearRepeat`).
  const presentNear = priorSentences.filter((sentence) => isEligibleSentence(sentence.text)).map((sentence) => nearForm(sentence.text));
  const isWordingRepeat = (text: string): boolean => {
    const tokens = wordingTokens(text);
    return (tokens.length >= 2 && presentWording.has(tokens.join(' '))) || isRunTogetherRepeat(tokens, presentWording);
  };

  const kept: Sentence[] = [];
  let dropped = 0;

  for (const sentence of sentences) {
    // A sentence may be DROPPED only when it is at least two words. Splitting on
    // "<terminator><whitespace>" cuts a clinical abbreviation — `Inj.`, `Tab.`, `Dr.` — into a
    // token of its own, and such a token is present in nearly any section that already names an
    // injection. Dropping it would silently delete the route from the NEXT drug line, which is
    // precisely the content loss OD-5 ranks worse than a duplicated sentence. A genuine restatement
    // of clinical content is never one word.
    const key = normaliseForComparison(sentence.text);
    if (
      isEligibleSentence(sentence.text) &&
      (present.has(key) ||
        isCutOffRepeat(sentence.text, presentSpaced) ||
        isWordingRepeat(sentence.text) ||
        isNearRepeat(nearForm(sentence.text), presentNear))
    ) {
      dropped += 1;
      continue;
    }
    kept.push(sentence);
    // TASK-1074 item 4 — and a sentence the addition ITSELF repeats is written once (L3: one sentence ×13).
    if (isEligibleSentence(sentence.text) && key.length > 0) {
      present.add(key);
      presentSpaced.push(spacedForm(sentence.text));
      const wording = wordingTokens(sentence.text);
      if (wording.length >= 2) presentWording.add(wording.join(' '));
      presentNear.push(nearForm(sentence.text));
    }
  }

  return {
    text: kept
      .map((sentence) => `${sentence.text}${sentence.separator}`)
      .join('')
      .trim(),
    dropped,
  };
}

// =================================================================================================
// TASK-1001 (wave 2) — cross-section repeats: FLAGGED, never dropped
// =================================================================================================

/**
 * How similar two sentences must be to count as the same one for the cross-section FLAG: the
 * Jaccard similarity of their token sets, inclusive.
 *
 * ## Why this path may match near-duplicates when the dedup above may not
 *
 * OD-5's caution about similarity matching is about DROPPING: a paraphrase the dedup mistook for a
 * repeat would silently delete something the clinician said. This path never removes anything —
 * the worst a false match can do is put a flag on text that was fine — so the argument that kept
 * the dedup exact does not apply here, and the observed case REQUIRES a looser match: the
 * `diagnosis` copy of the `family_history` paragraph read `that symptoms such as` where the
 * original read `that many of the symptoms such as`, so only its SECOND sentence was an exact
 * repeat and an exact-only rule would have flagged nothing. The tests' same-shape reconstruction
 * of that sentence pair scores 18/20 = 0.9.
 *
 * 0.8 still keeps apart two sentences that differ by a clinical word or two (`dry cough … at night`
 * against `wet cough … at dawn` is 10/14 ≈ 0.71). What it does NOT keep apart is a long sentence
 * whose only difference is a negation (`no`): that pair is flagged, which is the acceptable failure
 * of a rule that only flags.
 */
export const CROSS_SECTION_DUPLICATE_JACCARD = 0.8;

/**
 * The shortest run of consecutive eligible sentences that is flagged. A single shared sentence is
 * the ordinary case — the same vital sign in `objective` and `assessment`, the same drug line in
 * treatment history and the plan — and flagging it would put a flag on most notes.
 */
export const CROSS_SECTION_DUPLICATE_MIN_RUN = 2;

/**
 * The tokeniser for the similarity comparison. A NUMBER is one token — a run of digits with an
 * optional internal decimal point, so `1.05` stays `1.05` and never `1` + `05` — and a WORD is a
 * run of letters (with their combining marks, so a Malayalam word is not split at every vowel
 * sign). Everything else separates. Digits never fuse with letters: `1000mg` is `1000` + `mg`, so
 * the number is always visible to the digit rule below.
 */
const MATCH_TOKEN = /\p{N}+(?:\.\p{N}+)?|[\p{L}\p{M}]+/gu;
/** Non-global on purpose — see `WHITESPACE`. */
const NUMBER_TOKEN = /^\p{N}/u;

/** A sentence in the three forms the cross-section comparison reads. Comparison-only, never written. */
interface MatchForm {
  /** The dedup's own comparison key: equal keys are a match whatever the similarity says. */
  readonly key: string;
  readonly tokens: ReadonlySet<string>;
  /**
   * The number tokens as a sorted MULTISET: the same numbers in another order compare equal, and a
   * number that appears twice in one sentence must appear twice in the other.
   */
  readonly numbers: string;
}

function matchForm(text: string): MatchForm {
  const tokens = text.toLowerCase().match(MATCH_TOKEN) ?? [];
  return {
    key: normaliseForComparison(text),
    tokens: new Set(tokens),
    numbers: tokens
      .filter((token) => NUMBER_TOKEN.test(token))
      .sort()
      .join(' '),
  };
}

/**
 * Two sentences are the same sentence, for the FLAG, when either:
 *  - their normalised forms are equal (the dedup's own rule — so everything the dedup would call a
 *    repeat, this calls a repeat too); or
 *  - their token sets have a Jaccard similarity of at least {@link CROSS_SECTION_DUPLICATE_JACCARD}
 *    AND their number tokens are identical as a multiset.
 *
 * The number condition is not a refinement, it is the safety rule: `1000 mg` against `100 mg`, a
 * changed date, a changed count or a changed lab value is DIFFERENT clinical content however many
 * words the two sentences share, and is never reported as a repeat.
 */
function sentencesMatch(a: MatchForm, b: MatchForm): boolean {
  if (a.key.length > 0 && a.key === b.key) return true;
  if (a.numbers !== b.numbers) return false;
  let shared = 0;
  for (const token of a.tokens) if (b.tokens.has(token)) shared += 1;
  const union = a.tokens.size + b.tokens.size - shared;
  return union > 0 && shared / union >= CROSS_SECTION_DUPLICATE_JACCARD;
}

/** Another section of the same document, as the cross-section comparison sees it. */
interface SectionReference {
  readonly sectionKey: string;
  /** The compiled template's title for `sectionKey` — what `duplicateOfTitle` carries. */
  readonly title: string;
  readonly forms: readonly MatchForm[];
}

/**
 * The `duplicate` annotations for `content` — the text a turn writes into one section — against
 * every OTHER section of the same document.
 *
 * A run is a maximal stretch of at least {@link CROSS_SECTION_DUPLICATE_MIN_RUN} CONSECUTIVE
 * eligible sentences of `content`, every one of which matches (see `sentencesMatch`) some sentence
 * of ONE other section. A one-word or empty sentence is not eligible and ends a run. Runs are found
 * greedily left to right: at each sentence the longest run any single section supports wins (ties
 * go to the section earliest in template order), it is flagged, and the scan resumes after it — so
 * runs never overlap.
 *
 * Offsets index `content`, and span the run's first sentence start to its last sentence end —
 * exactly the text, never the separator after it. Each annotation names the other section twice:
 * `duplicateOf` (its key) and `duplicateOfTitle` (its compiled title).
 */
function crossSectionDuplicates(content: string, references: readonly SectionReference[]): SectionAnnotationDto[] {
  const sentences = splitSentences(content);
  const forms = sentences.map((sentence) => (isEligibleSentence(sentence.text) ? matchForm(sentence.text) : null));
  const annotations: SectionAnnotationDto[] = [];

  let at = 0;
  while (at < sentences.length) {
    let best: { reference: SectionReference; length: number } | undefined;
    for (const reference of references) {
      let length = 0;
      for (;;) {
        const form = forms[at + length];
        if (!form || !reference.forms.some((candidate) => sentencesMatch(form, candidate))) break;
        length += 1;
      }
      if (length >= CROSS_SECTION_DUPLICATE_MIN_RUN && (!best || length > best.length)) best = { reference, length };
    }

    if (!best) {
      at += 1;
      continue;
    }
    annotations.push({
      kind: 'duplicate',
      start: sentences[at]!.start,
      end: sentences[at + best.length - 1]!.end,
      duplicateOf: best.reference.sectionKey,
      // The title as HOPE knows it, so a client that holds the section under another key (or under
      // a generic identity) can still name it rather than print a raw key.
      duplicateOfTitle: best.reference.title,
    });
    at += best.length;
  }

  return annotations;
}

/** One section of a FINISHED document, as {@link crossSectionDuplicateAnnotations} reads it. */
export interface DocumentSectionText {
  readonly sectionKey: string;
  /** What a `duplicate` naming this section carries as `duplicateOfTitle`. */
  readonly title: string;
  readonly content: string;
}

/**
 * TASK-1001 (wave 2, final note) — the cross-section `duplicate` annotations of a FINISHED document:
 * the detector a turn runs (`crossSectionDuplicates`, above), over text that will not change again.
 *
 * The live flags are computed per turn, against whatever the other sections held at that moment, so
 * they describe the note as it was being written. A note that has been finalised needs them computed
 * over its final text, and by THIS rule rather than a second copy of it — which is why this exists.
 *
 * Returns one list per input section, index-aligned, each exactly what `crossSectionDuplicates`
 * returns for it: offsets are section-LOCAL (they index that section's own `content`) and a list is
 * empty when nothing is flagged. Each section is compared with the sections BEFORE it in the order
 * given and never after, so a passage in two sections is flagged once, on the later copy, pointing
 * at the earlier — the outcome `applyTurn` gives one turn writing a paragraph into two sections. Two
 * entries sharing a `sectionKey` are one section and are never compared with each other, as
 * `applyTurn` never compares a section with itself.
 *
 * Pure: content is read for the comparison and never altered, reordered or dropped.
 */
export function crossSectionDuplicateAnnotations(sections: readonly DocumentSectionText[]): SectionAnnotationDto[][] {
  const forms = sections.map((section) => splitSentences(section.content).map((sentence) => matchForm(sentence.text)));

  return sections.map((section, index) => {
    const references: SectionReference[] = [];
    for (let at = 0; at < index; at += 1) {
      const other = sections[at]!;
      if (other.sectionKey === section.sectionKey) continue;
      references.push({ sectionKey: other.sectionKey, title: other.title, forms: forms[at]! });
    }
    return crossSectionDuplicates(section.content, references);
  });
}

// =================================================================================================
// TASK-1022 — "nothing stated" placeholders are not content
// =================================================================================================

/**
 * A live replay (gemma-4-e2b) answered a section the transcript had not reached with PROSE rather
 * than `null` — "No new instructions or orders were stated in the current transcript." — and the
 * fold appended it like any other addition. It then sat beside the real orders for the rest of the
 * consultation. The prompt already forbids it ("never a placeholder"); this is where it is enforced.
 *
 * Deliberately CONSERVATIVE, like `JSON_NULL_SENTINELS`: a sentence is a placeholder only when its
 * WHOLE normalised text matches one of these anchored patterns, and every pattern describes the
 * DOCUMENTATION ("not stated", "no orders", "… in the current transcript"), never the PATIENT. A
 * pertinent negative — "No chest pain reported", "No known drug allergies" — is a finding and does
 * not match; nor does a bare `None` / `Nil`, which is a legitimate clinical answer ("Allergies:
 * None"). A subject-bearing "X was not mentioned" matches ONLY with a transcript scope ("… in the
 * current transcript"), because without one "Fever not reported" can be read as a denial.
 */
const PLACEHOLDER_STATE_VERB = '(?:stated|mentioned|discussed|reported|documented|recorded|provided|given|specified|issued|noted|addressed|covered)';
const PLACEHOLDER_COPULA = '(?:(?:was|were|is|are|has been|have been) )?';
const PLACEHOLDER_TRANSCRIPT =
  '(?:in|during|from|by|for) (?:the |this )?(?:current |new |latest |partial )?(?:transcript|turn|segment|update)(?: so far)?';
// TASK-1092 wave-6 lane B (e2e r20) — "none discussed today" opened encounter 1's Plan above the orders:
// a visit scope ("today", "at this visit") is the same "nothing stated" marker.
const PLACEHOLDER_SCOPE = `(?: ${PLACEHOLDER_TRANSCRIPT})?(?: so far| yet)?(?: today| at this visit| this visit| during this visit)?`;
const PLACEHOLDER_QUALIFIER = '(?:(?:new|further|additional|other|specific|relevant) )*';
const PLACEHOLDER_DOC_NOUN = '(?:instructions?|orders?|information|details?|data|content|updates?)';

export const PLACEHOLDER_SENTENCE_PATTERNS: readonly RegExp[] = [
  // A bare marker: "N/A", "Not applicable", "None reported", "No data".
  new RegExp(`^(?:n/a|not applicable|not available|none ${PLACEHOLDER_STATE_VERB}|no data|no information|nothing to report)${PLACEHOLDER_SCOPE}$`),
  // "Not discussed", "Not mentioned in the current transcript".
  new RegExp(`^${PLACEHOLDER_COPULA}not (?:yet )?${PLACEHOLDER_STATE_VERB}${PLACEHOLDER_SCOPE}$`),
  // "No new instructions or orders were stated in the current transcript." — documentation nouns only.
  new RegExp(
    `^(?:there (?:was|were|is|are|has been|have been) )?no ${PLACEHOLDER_QUALIFIER}${PLACEHOLDER_DOC_NOUN}` +
      `(?:(?:,| or| and|/) ?${PLACEHOLDER_QUALIFIER}${PLACEHOLDER_DOC_NOUN})*(?: ${PLACEHOLDER_COPULA}${PLACEHOLDER_STATE_VERB})?${PLACEHOLDER_SCOPE}$`,
  ),
  // "Nothing new was reported in this turn."
  new RegExp(`^nothing(?: new| further| else)?(?: ${PLACEHOLDER_COPULA}${PLACEHOLDER_STATE_VERB})?${PLACEHOLDER_SCOPE}$`),
  // "Medications were not mentioned in the current transcript." — any subject, transcript scope REQUIRED.
  new RegExp(`^.{1,80}? ${PLACEHOLDER_COPULA}not ${PLACEHOLDER_STATE_VERB} ${PLACEHOLDER_TRANSCRIPT}$`),
  // "No chest pain was mentioned in the current transcript." — likewise, transcript scope REQUIRED.
  new RegExp(`^no .{1,80}? ${PLACEHOLDER_COPULA}${PLACEHOLDER_STATE_VERB} ${PLACEHOLDER_TRANSCRIPT}$`),
];

/** Comparison-only form: lowercased, bullet and wrapping brackets removed, trailing punctuation stripped. */
function placeholderForm(sentence: string): string {
  let form = sentence.toLowerCase().replace(/\s+/g, ' ').trim();
  form = form.replace(/^[-*•–—]+\s*/, '');
  form = form.replace(/[.!;:…]+$/, '').trim();
  form = form.replace(/^[([]\s*(.*?)\s*[)\]]$/, '$1');
  return form.replace(/[.!;:…]+$/, '').trim();
}

// =================================================================================================
// TASK-1054 — change-narration is not content
// =================================================================================================

/**
 * A live run (gemma-4-e2b, ArcaAI `arcaai-gen-soap-new-visit`) answered four sections with a DIFF of
 * the note rather than the note — "The previous note stated no presenting complaints were recorded
 * yet; this update adds the new symptoms described by the patient." — and the fold wrote it like any
 * other addition. A sentence that describes the NOTE (the previous note, this update, what the
 * update adds) rather than the PATIENT is dropped here, beside the placeholder guard.
 *
 * Deliberately NARROW, matched on the same normalised form as the placeholders. Every pattern needs
 * a documentation subject ("the previous note", "this update", "the note") or a documentation-state
 * clause ("… were recorded yet"); a clinical sentence that merely contains "previous" — "Previous MI
 * in 2019.", "HbA1c was noted as 7.8 percent at a previous visit.", "Previous notes show a penicillin
 * allergy." (plural: an older record, not this note) — matches none of them.
 */
const META_NOTE_SUBJECT = '(?:previous|prior|existing|current|earlier|original) (?:note|summary|section|version|draft)';
const META_NOTE_VERB =
  '(?:stated|states|said|says|noted|notes|recorded|records|documented|documents|had|has|contained|contains|listed|lists|mentioned|mentions|included|includes|indicated|indicates|read|reads|did not|does not|now)';
const META_UPDATE_NOUN = '(?:update|revision|addition|turn|entry)';
const META_UPDATE_VERB = '(?:adds|add|includes|introduces|documents|records|captures|provides|reflects|updates|revises|now)';
const META_RECORD_VERB = '(?:recorded|documented|captured|written|entered|added)';

/** TASK-1078 item 2 — the conversation's own coverage verbs ("was not discussed"). */
const META_DISCUSSION_VERB = '(?:discussed|elicited|addressed|covered|explored|asked about|enquired about|inquired about|documented|mentioned)';
/** TASK-1078 item 2 — a reference to THIS consultation's transcript or metadata, in a sentence with an absence in it. */
const META_TRANSCRIPT_REF =
  '(?=.*\\b(?:no|not|none|nothing|neither|nor|without|lacks?|lacking|absent|beyond|partial|unclear|unknown|unavailable)\\b)' +
  '.*\\b(?:the|this|current|partial|available|provided|given|full|consultation) (?:transcripts?|transcription|metadata|recording)\\b';

/**
 * TASK-1092 N6 — "<the consultation> is/was (still) in progress / ongoing / underway / not (yet) concluded
 * [at this point]". The subject is the consultation itself, never a symptom or finding.
 */
const CONSULTATION_STATE_PATTERN = new RegExp(
  '^(?:[a-z][a-z &/-]{0,40}: )?(?:the |this |current )?(?:consultation|encounter|visit|conversation|session)(?: is| was| remains| has been| has)? ' +
    '(?:still |currently |now )?(?:in progress|ongoing|underway|continuing|not (?:yet )?(?:been )?(?:complete|completed|finished|concluded|over|ended))' +
    '(?: (?:at this point|so far|at the moment|currently|right now|when the (?:transcript|recording|audio) (?:ended|stopped|was captured)))?$',
);

export const META_NARRATION_PATTERNS: readonly RegExp[] = [
  // "The previous note stated no … yet", "The existing section had no reports recorded yet".
  new RegExp(`^(?:the |per the |in the |as per the )?${META_NOTE_SUBJECT} (?:(?:already|also|only) )?${META_NOTE_VERB}\\b`),
  // "…; this update adds the new symptoms", "This update introduces a working diagnosis".
  /\bthis (?:update|revision)\b/,
  // "The update adds …", "This addition documents …".
  new RegExp(`\\b(?:the|this) ${META_UPDATE_NOUN} ${META_UPDATE_VERB}\\b`),
  // "The note now includes the new symptoms", "The section has been updated to …".
  /^(?:the )?(?:note|summary|section) (?:now )?(?:includes|contains|lists|reflects|adds|has been updated|is updated|was updated)\b/,
  // "Adds the new BP and pulse readings."
  /^(?:it |this )?adds (?:the )?(?:new|newly|additional|further|current|latest)\b/,
  // "No presenting complaints were recorded yet." — the NOTE's state, so `yet` is required.
  new RegExp(`\\b(?:no|none|nothing)\\b.{0,60}?\\b${META_RECORD_VERB}\\b.{0,20}?\\byet\\b`),
  new RegExp(`\\b(?:no|none|nothing)\\b.{0,60}?\\byet (?:been )?${META_RECORD_VERB}\\b`),
  // TASK-1077 item 4 (e2e r6 L1) — "The plan of care was updated to include orders for …", "The patient
  // education and consent section was updated to reflect …": an edit to the NOTE, whatever its subject.
  /\b(?:was|were|is|are|has been|have been|had been) (?:updated|amended|revised|expanded|modified) (?:to (?:include|reflect|add|document|show|capture|note|record|mention|indicate|incorporate))\b/,
  // "Information about the medication change was added." — a documentation noun as the subject.
  /\b(?:information|details?|data|content)\b.{0,100}?\b(?:was|were|is|are|has been|have been|had been) (?:added|included|appended|inserted|incorporated)\b/,
  /^(?:added|updated) (?:the )?(?:information|details?|data|content)\b/,
  // TASK-1078 item 2 (e2e r7 L1/L3) — what the CONVERSATION did not cover is not a finding. A note
  // never cites its transcript: "… are not provided in the transcript or metadata", "… was elicited in
  // the transcript", "… in this partial transcript" — a sentence about the transcript with an absence
  // in it. ("BCR-ABL transcript levels" names no transcript of this consultation.)
  new RegExp(`${META_TRANSCRIPT_REF}`),
  // "X were not discussed", "Consent was not explicitly documented" — not covered, with any subject.
  // The discussion verbs only: "Fever was not reported" (a denial) and "Antibiotics were not provided"
  // (not given) stay clinical.
  new RegExp(`\\b(?:was|were|is|are|has been|have been) not (?:yet )?(?:(?:explicitly|specifically|further|formally) )?${META_DISCUSSION_VERB}\\b`),
  // "No family history of … was discussed", "No information regarding … was elicited".
  new RegExp(`^no .{1,200}? (?:was|were|has been|have been) (?:yet )?${META_DISCUSSION_VERB}\\b`),
  // "No detailed symptom evolution narrative … were provided beyond the current complaint".
  /^no (?:(?:further|more|other|additional|specific|detailed) )+.{1,200}? (?:was|were|has been|have been) (?:provided|given|obtained|described|available|offered)\b/,
  // TASK-1092 N6 (e2e r17) — "The consultation is still in progress." under Plan: the STATE OF THE
  // CONSULTATION, not a statement about the patient. Subject and state are both required, so a clinical
  // sentence that merely mentions the consultation ("Chest pain was ongoing during the consultation")
  // matches nothing; an optional "Plan: " label is looked through.
  CONSULTATION_STATE_PATTERN,
  // TASK-1079 r13 lane V (d) — "No vital has been stated in this encounter yet.": the live prompt's own
  // line, copied into the exam. `yet` or an encounter scope is REQUIRED: "No fever has been reported."
  // is a denial.
  /^no .{1,60}? (?:has|have) (?:yet )?been (?:stated|mentioned|given|provided|documented|recorded|measured|taken)\b.{0,40}?\b(?:yet|in (?:this|the current) (?:encounter|visit|consultation))$/,
  // TASK-1092 wave-6 lane B (e2e r20) — "Systemic findings not detailed beyond vitals." (Physical
  // Examination): how much the NOTE says, not a finding. "detailed" / "elaborated" only — "Pain not
  // described as radiating" is the patient's description and stays.
  /\bnot (?:further |otherwise )?(?:detailed|elaborated)\b/,
  /\bnot (?:further )?described beyond\b/,
  // "No new history recorded today." (History of Illness): the record's state. A qualifier (new / further /
  // additional) and a RECORD verb are both required, so "No new symptoms reported." stays a denial.
  /^no (?:(?:new|further|additional|other) )+.{1,60}? (?:(?:was|were|has been|have been) )?(?:recorded|documented|captured|entered|written)(?: (?:today|so far|yet|at this visit))?$/,
];

function isMetaNarrationForm(form: string): boolean {
  return META_NARRATION_PATTERNS.some((pattern) => pattern.test(form));
}

/**
 * Not content: a "nothing stated" placeholder (TASK-1022) OR change-narration (TASK-1054). The name
 * is kept from TASK-1022 because every caller wants exactly this question answered.
 */
function isPlaceholderSentence(sentence: string): boolean {
  const form = placeholderForm(sentence);
  // A "sentence" of punctuation alone (a stray `-`) carries nothing either.
  if (form.length === 0 || PLACEHOLDER_SENTENCE_PATTERNS.some((pattern) => pattern.test(form)) || isMetaNarrationForm(form)) return true;
  // TASK-1092 wave-6 lane B (e2e r20) — and a LABELLED one: "Name: Not stated", "Menstrual history: Not
  // discussed." were written into the live note as content. The label names what is missing; the line
  // still states nothing (it was kept by TASK-1079 r14 lane V (b); the owner's round-20 review lists it
  // as a leftover).
  const labelled = SENTENCE_LABEL.exec(form);
  if (!labelled) return false;
  const rest = form.slice(labelled[0].length).trim();
  return rest.length > 0 && PLACEHOLDER_SENTENCE_PATTERNS.some((pattern) => pattern.test(rest));
}

/**
 * TASK-1022 — true when EVERY sentence of `text` is a "nothing stated" placeholder (TASK-1054: or
 * change-narration). Empty text is `false`: it is nothing, not a placeholder.
 */
export function isNothingStatedPlaceholder(text: string): boolean {
  const sentences = splitSentences(text);
  return sentences.length > 0 && sentences.every((sentence) => isPlaceholderSentence(sentence.text));
}

/**
 * `text` without its placeholder sentences — every other sentence in its original text, order and
 * layout. Returns `text` itself (byte-identical) when there is nothing to remove, and `''` when
 * nothing else is left.
 */
function withoutPlaceholderSentences(text: string): string {
  const sentences = splitSentences(text);
  const kept = sentences.filter((sentence) => !isPlaceholderSentence(sentence.text));
  if (kept.length === sentences.length) return text;
  return kept
    .map((sentence) => `${sentence.text}${sentence.separator}`)
    .join('')
    .trim();
}

/** A turn with the placeholder sentences removed from every `addition` / `revision` (see `asContent`). */
function withoutPlaceholders(turn: ParsedTurn): ParsedTurn {
  const cleaned: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    const addition = section.addition === undefined ? undefined : withoutPlaceholderSentences(section.addition.trim());
    const revision = section.revision === undefined ? undefined : withoutPlaceholderSentences(section.revision.trim());
    const next: TurnSection = {
      ...(addition ? { addition } : {}),
      ...(revision ? { revision } : {}),
      ...(section.contradiction ? { contradiction: section.contradiction } : {}),
    };
    if (next.addition !== undefined || next.revision !== undefined) cleaned[key] = next;
  }
  return cleaned;
}

// =================================================================================================
// TASK-1078 item 2 — a greeting, and a bare "None" where None answers nothing
// =================================================================================================

/**
 * A sentence that is only a greeting or a thank-you ("Welcome back", "Good morning"). TASK-1079 r15
 * lane V (c) — or only an acknowledgement ("Understood.", "Okay.", "Noted.").
 */
const GREETING_ONLY =
  /^(?:(?:welcome|welcome back|good (?:morning|afternoon|evening|day)|hello|hi|hey|thank you|thanks|nice to (?:see|meet) you|understood|okay|ok|alright|all right|noted|got it)[\s,]*)+$/;
/**
 * TASK-1079 r15 lane V (a) — e2e r15 (encounter 1): Family History read "Family history of heart disease:
 * Patient asked about parents or brothers having heart attacks." — the doctor's QUESTION, narrated (and
 * misattributed). A sentence that narrates a question ("<anyone> asked about …", "the doctor asked if …",
 * "the patient was asked whether …") says what was asked, not what is true, and is no note text. The
 * patient's own question ("The patient asked if aspirin is safe …") records a concern and stays.
 * Matched on the placeholder form with a leading "<label>: " taken off.
 */
const QUESTION_NARRATION =
  /^(?:the )?(?:(?:patient|doctor|clinician|physician|provider|nurse|consultant)(?: was| has been| had been)? (?:asked|enquired|inquired|questioned) (?:about|regarding)\b|(?:doctor|clinician|physician|provider|nurse|consultant) (?:asked|enquired|inquired|questioned) (?:if|whether)\b|patient (?:was|has been|had been) (?:asked|questioned) (?:if|whether)\b)/;
/**
 * TASK-1092 lane N2 (F9 c) — e2e r17 rerun, encounter 1: Family History read "- Family history of heart
 * disease: Asked about parents or brothers having heart attacks." — the same narrated question with NO
 * subject, which the rule above (it names who asked) let through. A subject-less "Asked about / whether /
 * if …" is a narrated question too, unless the sentence carries the answer ("Asked about chest pain at
 * rest, which the patient denied.").
 */
const BARE_QUESTION_NARRATION =
  /^(?:also )?(?:asked|enquired|inquired|questioned)(?: (?:the patient|him|her|them))? (?:about|whether|if|regarding)\b/;
const ANSWER_IN_SENTENCE =
  /\b(?:which|who|denie[sd]|deny|denying|confirm\w*|report\w*|said|says|stated?|answer\w*|repl\w*|respond\w*|admit\w*|negative|positive|yes|no)\b/;

function isNarratedQuestion(form: string): boolean {
  if (QUESTION_NARRATION.test(form)) return true;
  const bare = BARE_QUESTION_NARRATION.exec(form);
  return bare !== null && !ANSWER_IN_SENTENCE.test(form.slice(bare[0].length));
}
const SENTENCE_LABEL = /^[^:]{1,60}: /;
/**
 * TASK-1079 r15 lane V (e) — e2e r15 (UI15A): Presenting Complaints read "Patient reported being okay and
 * a bit tired due to terrible traffic this morning" — the greeting's small talk. A sentence about the
 * journey in is no clinical statement; a road traffic ACCIDENT is history and stays.
 */
const SMALL_TALK = /\b(?:traffic|commute|commuting)\b(?!\s+(?:accidents?|collisions?|crash(?:es)?|injur\w*|trauma|incidents?))/;
/**
 * TASK-1079 r15 lane V (a) — the encounter's own denial of a family history ("No, no family history of
 * heart disease"), in the transcript's words: what a dropped family-history QUESTION is replaced with.
 */
const FAMILY_DENIAL =
  /\bno (?:known |significant |relevant )?family history(?: of [^.?!,;]{1,60}?)?(?=\s*[.?!,;]|\s+(?:my|his|her|i|but|and|in)\b|\s*$)/i;
const BARE_NONE = /^(?:none|nil)$/;
const ILLNESS_SECTION_WORDS = /\billness\b/;
const FAMILY_SECTION_WORDS = /\bfamily\b/;
/** The encounter says nobody in the family has it: "no family history", "no history of X in the family", a negative family-history answer. Never "no family members came". */
const FAMILY_NONE_STATED =
  /\bno (?:known |significant |relevant )?family history\b|\bno (?:known |significant )?history of [^.?!]{1,80}? in the (?:family|household)\b|\bfamily (?:history )?(?:is |was )?(?:negative|unremarkable|nil)\b|\bfamily\b[^.?!]*\?\s*(?:no|nope|nothing|none|not that i know|not really)\b/i;
/** Sections where "None" / "Nil" is a clinician's answer ("Allergies: None") — anywhere else it says nothing. */
const NONE_ANSWER_SECTION =
  /\b(?:allerg\w*|medications?|medicines?|drugs?|history|habits?|risk|exposures?|complications?|comorbidit\w*|social|surgical|family)\b/;

/**
 * e2e r7 (L2 enc 2, L3 B): the live Patient Education read "Welcome back" (the doctor's greeting) and
 * the Diagnosis and Patient Education read "None". A greeting is never note text; a bare "None" / "Nil"
 * is kept only where it answers the section's question (allergies, medicines, history, risk factors).
 */
function withoutNonAnswers(
  turn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  transcript?: string,
  existing: ReadonlyMap<string, string> = new Map(),
): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  let changed = false;
  const next: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    const words = sectionWords(key, titles.get(key) ?? key);
    let noneAnswers = NONE_ANSWER_SECTION.test(words);
    // TASK-1079 item 2 — with the transcript in hand, a bare "None" in Family History stands only when
    // the encounter says there is none, and in History of Illness it never answers anything.
    if (noneAnswers && transcript !== undefined) {
      if (ILLNESS_SECTION_WORDS.test(words)) noneAnswers = false;
      else if (FAMILY_SECTION_WORDS.test(words)) noneAnswers = FAMILY_NONE_STATED.test(transcript);
    }
    const kept: MutableTurnSection = { ...section };
    let questionDropped = false;
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      const survivors = sentences.filter((sentence) => {
        const form = placeholderForm(sentence.text);
        // TASK-1079 r15 lane V (a, e) — a narrated question, and small talk, are no note text.
        if (isNarratedQuestion(form.replace(SENTENCE_LABEL, ''))) {
          questionDropped = true;
          return false;
        }
        if (SMALL_TALK.test(form)) return false;
        return !GREETING_ONLY.test(form) && (noneAnswers || !BARE_NONE.test(form));
      });
      if (survivors.length === sentences.length) continue;
      changed = true;
      const text = survivors
        .map((sentence) => `${sentence.text}${sentence.separator}`)
        .join('')
        .trim();
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    // TASK-1079 r15 lane V (a) — a family-history QUESTION the encounter answered with a denial: the
    // section states the denial, in the transcript's words, unless it already does.
    if (questionDropped && transcript !== undefined && FAMILY_SECTION_WORDS.test(words)) {
      const denial = FAMILY_DENIAL.exec(transcript)?.[0];
      const held = [existing.get(key) ?? '', kept.addition ?? '', kept.revision ?? ''].join('\n');
      if (denial && !FAMILY_NONE_STATED.test(held)) {
        const line = `${capitalised(denial.trim())}.`;
        if (kept.revision !== undefined) kept.revision = `${kept.revision} ${line}`;
        else kept.addition = kept.addition ? `${kept.addition} ${line}` : line;
      }
    }
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
    else changed = true;
  }
  return changed ? next : turn;
}

// =================================================================================================
// TASK-1022 — one turn, near-identical text in several sections: keep it in ONE
// =================================================================================================

/** The kind of section a template declares, read from its key AND title (keys vary per template). */
type RoutableSectionKind = 'plan' | 'follow-up' | 'orders';
/** The kind of text a turn wrote. */
type RoutableContentKind = 'plan' | 'orders';

function routableSectionKind(key: string, title: string): RoutableSectionKind | undefined {
  const words = ` ${`${key} ${title}`.toLowerCase().replace(/[_\-‐‑–]+/g, ' ')} `;
  if (/\bfollow ?up\b/.test(words)) return 'follow-up';
  if (/\b(?:instructions?|orders?)\b/.test(words)) return 'orders';
  // "Treatment History" / "Previous Plan" describe the past, not today's plan.
  if (/\b(?:plan|treatment|management)\b/.test(words) && !/\b(?:history|previous|prior|past)\b/.test(words)) return 'plan';
  return undefined;
}

const ROUTING_DOSE =
  /\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|ml|iu|units?|milligrams?|micrograms?|grams?|millilit(?:re|er)s?|tablets?|tabs?|puffs?|drops?)\b/i;
const ROUTING_FREQUENCY =
  /\b(?:once|twice|thrice|three times|four times|daily|nightly|weekly|hourly|od|bd|bid|tds|tid|qid|qds|prn|at night|every (?:morning|evening|night|day|\d+ hours?))\b/i;
const ROUTING_PRESCRIBING = /\b(?:start|starting|prescrib(?:e|ed|ing)|initiat(?:e|ing)|continue|continuing)\b/i;
const ROUTING_ORDER =
  /\b(?:come back|return (?:in|after|on|if)|repeat|go to (?:the )?emergency|emergency department|follow[\s-]?up|review (?:in|after|on)|see (?:you|me) (?:in|after|on))\b/i;

/**
 * A new prescription or plan is a DOSE with a frequency or a prescribing verb ("starting",
 * "continue", "prescribe") — a dose is required, so "chest pain continues" or a lab value
 * ("142 mg/dL") is never mistaken for one. An order / instruction is return, repeat, emergency or
 * follow-up wording. Plan is checked first.
 */
function routableContentKind(text: string): RoutableContentKind | undefined {
  if (ROUTING_DOSE.test(text) && (ROUTING_FREQUENCY.test(text) || ROUTING_PRESCRIBING.test(text))) return 'plan';
  if (ROUTING_ORDER.test(text)) return 'orders';
  return undefined;
}

/**
 * The subject + verb a model puts in front of the same prescription line in different sections —
 * "Start X", "Patient is starting X", "I am starting X", "Continue X" — and the bullet marker before
 * it. Stripped for the ROUTING comparison only (never written, never used by the flag): the verb
 * says how the line was phrased, not what was prescribed. Narrow on purpose — the number multiset
 * and the Jaccard threshold still decide everything that follows it.
 */
const ROUTING_LEAD = /^(?:(?:the )?patient (?:is|was) |i am |i'm |we are |we're )?(?:start(?:ing|ed)?|continu(?:e|ing))\s+/i;
const ROUTING_BULLET = /^[\s\-*•–—]+/;

function routingText(sentence: string): string {
  const unbulleted = sentence.replace(ROUTING_BULLET, '');
  return unbulleted.replace(ROUTING_LEAD, '');
}

/**
 * The live replays' turns wrote the same prescription into several sections at once: run 1 put one
 * near-identical paragraph into `current_medications`, `additional_data` AND
 * `instructions_and_orders` and never into `treatment_plan`; run 4 wrote the plan's bullet lines
 * into `current_medications` and one of them, reworded ("Patient is starting …"), into
 * `additional_data`. This keeps each such SAME-TURN repeat in exactly one section, per SENTENCE /
 * bullet line (the whole additions differ, so grouping whole additions misses run 4):
 *
 * - candidates are the turn's `addition`s, and `revision`s on a section with no real content (a
 *   first write); a contradiction-backed revision is never touched. Each candidate is split with
 *   the dedup's own splitter, and only ELIGIBLE sentences (two words or more) take part;
 * - two sentences are the same by the cross-section flag's own measure (`sentencesMatch`: Jaccard
 *   >= {@link CROSS_SECTION_DUPLICATE_JACCARD}, identical number multiset) after the leading bullet
 *   and subject/verb (`routingText`) are stripped; a group must span at least two sections;
 * - a group is routed only when its text is a PLAN (→ a plan section) or an ORDER (→ a follow-up
 *   section, else an instructions/orders section). A member of the right kind wins; otherwise the
 *   template's first section of that kind receives it, appended after its own addition this turn;
 *   otherwise the first member in template order keeps it. The group's sentence is REMOVED from
 *   every other section's text, whose remaining sentences stay verbatim; a section left with
 *   nothing writes nothing;
 * - the kept variant loses no words: the one whose stripped form is longest. On a tie a member
 *   target keeps its OWN wording, and an outside target receives the longest raw variant;
 * - a group of any OTHER text keeps the TASK-1001 owner decision: written everywhere and FLAGGED.
 *
 * A no-op for a template with no plan / follow-up / orders section. Cross-TURN repeats are not
 * candidates at all: they keep the flag.
 */
function routeSameTurnRepeats(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const kinds = new Map(compiled.sectionKeys.map((key) => [key, routableSectionKind(key, titles.get(key) ?? key)]));
  if (![...kinds.values()].some((kind) => kind !== undefined)) return turn;

  interface Candidate {
    readonly key: string;
    readonly field: 'addition' | 'revision';
    readonly sentences: readonly Sentence[];
  }
  interface Member {
    readonly candidate: number;
    readonly sentence: number;
    readonly form: MatchForm;
    /** Length of the stripped comparison text — what "loses no words" is measured on. */
    readonly weight: number;
  }
  const candidates: Candidate[] = [];
  const members: Member[] = [];
  for (const key of compiled.sectionKeys) {
    const section = turn[key];
    if (!section) continue;
    let field: Candidate['field'];
    let text: string | undefined;
    if (section.revision !== undefined) {
      const before = existing.get(key) ?? '';
      if (section.contradiction || (before.trim().length > 0 && !isNothingStatedPlaceholder(before))) continue;
      field = 'revision';
      text = section.revision;
    } else {
      field = 'addition';
      text = section.addition;
    }
    if (!text) continue;
    const sentences = splitSentences(text);
    const candidate = candidates.length;
    candidates.push({ key, field, sentences });
    for (const [index, sentence] of sentences.entries()) {
      if (!isEligibleSentence(sentence.text)) continue;
      const stripped = routingText(sentence.text);
      if (!isEligibleSentence(stripped)) continue;
      members.push({ candidate, sentence: index, form: matchForm(stripped), weight: normaliseForComparison(stripped).length });
    }
  }
  if (candidates.length < 2) return turn;

  // Connected components over the pairwise match, members kept in template-then-sentence order.
  const groupOf = members.map((_, index) => index);
  const root = (index: number): number => (groupOf[index] === index ? index : (groupOf[index] = root(groupOf[index]!)));
  for (let a = 0; a < members.length; a += 1) {
    for (let b = a + 1; b < members.length; b += 1) {
      if (members[a]!.candidate === members[b]!.candidate) continue;
      if (sentencesMatch(members[a]!.form, members[b]!.form)) groupOf[root(b)] = root(a);
    }
  }
  const groups = new Map<number, Member[]>();
  for (const [index, member] of members.entries()) {
    const group = groups.get(root(index)) ?? [];
    group.push(member);
    groups.set(root(index), group);
  }

  const textOf = (member: Member): string => candidates[member.candidate]!.sentences[member.sentence]!.text;
  const keyOf = (member: Member): string => candidates[member.candidate]!.key;
  /** Per candidate: sentence index → replacement text (a member target's kept variant) or null (removed). */
  const edits = candidates.map(() => new Map<number, string | null>());
  /** Per outside target: the kept variants it receives, with the separator that followed each. */
  const received = new Map<string, { text: string; separator: string }[]>();

  for (const group of groups.values()) {
    if (new Set(group.map(keyOf)).size < 2) continue;
    const longestRaw = group.reduce((longest, m) => (textOf(m).length > textOf(longest).length ? m : longest));
    const contentKind = routableContentKind(textOf(longestRaw));
    if (!contentKind) continue;

    const preferred: readonly RoutableSectionKind[] = contentKind === 'plan' ? ['plan'] : ['follow-up', 'orders'];
    const member = preferred.map((kind) => group.find((m) => kinds.get(keyOf(m)) === kind)).find(Boolean);
    const outsider = member
      ? undefined
      : preferred.map((kind) => compiled.sectionKeys.find((key) => kinds.get(key) === kind && turn[key]?.revision === undefined)).find(Boolean);
    const target = member ? keyOf(member) : (outsider ?? keyOf(group[0]!));
    const own = member ?? group.find((m) => keyOf(m) === target);

    const heaviest = Math.max(...group.map((m) => m.weight));
    const kept =
      own && own.weight === heaviest
        ? own
        : group.filter((m) => m.weight === heaviest).reduce((a, b) => (textOf(b).length > textOf(a).length ? b : a));

    for (const m of group) {
      if (keyOf(m) !== target) edits[m.candidate]!.set(m.sentence, null);
    }
    if (own) {
      if (kept !== own) edits[own.candidate]!.set(own.sentence, textOf(kept));
    } else {
      const separator = candidates[kept.candidate]!.sentences[kept.sentence]!.separator;
      const list = received.get(target) ?? [];
      list.push({ text: textOf(kept), separator });
      received.set(target, list);
    }
  }

  const next: Record<string, TurnSection> = { ...turn };
  for (const [index, candidate] of candidates.entries()) {
    const edit = edits[index]!;
    if (edit.size === 0) continue;
    const text = candidate.sentences
      .flatMap((sentence, at) => {
        const replacement = edit.get(at);
        if (replacement === null) return [];
        return [`${replacement ?? sentence.text}${sentence.separator}`];
      })
      .join('')
      .trim();
    if (text.length === 0) delete next[candidate.key];
    else next[candidate.key] = { ...turn[candidate.key], [candidate.field]: text };
  }
  for (const [target, list] of received) {
    // Re-joined in the authors' own layout; a variant that ended its source text gets a line break.
    const block = list
      .map(({ text, separator }, at) => (at === list.length - 1 ? text : `${text}${separator.length > 0 ? separator : '\n'}`))
      .join('')
      .trim();
    const own = next[target]?.addition;
    next[target] = { ...next[target], addition: own ? `${own}\n\n${block}` : block };
  }
  return next;
}

// =================================================================================================
// TASK-1074 item 4 — repeated content is ROUTED to its home section (owner decision 2026-10-18)
// =================================================================================================

/**
 * OWNER DECISION 2026-10-18 (TASK-1074 item 4), amending TASK-1001 "flag, never drop" for this case:
 * live content that is a REPEAT is routed to its home section, and a same-section verbatim repeat is
 * collapsed (`withoutSentencesAlreadyPresent`). The e2e r3 drafts showed why a flag was not enough:
 * one sentence ×13 under Presenting Complaints, the complaint written under Patient Demographics, and
 * a prescription under Patient Demographics. Two deterministic rules, nothing similarity-based:
 *
 * 1. A DEMOGRAPHICS / identifiers section holds identity only. A sentence there with no identity word
 *    (name, age, sex, hospital number, …) is not written there: when another section already holds it
 *    (or this turn writes it elsewhere) it is dropped, otherwise it moves to its home — a prescription
 *    to the plan (else the medications section), a dose to the medications section (else the plan), an
 *    order to the follow-up (else orders) section, anything else to the complaints (else history of
 *    illness) section. With no home in the template it stays.
 * 2. A prescription or order written into a section that is NOT its home, when its home section
 *    already holds the SAME sentence (the dedup's exact comparison form), is not written again.
 *    History sections (treatment / drug history, previous plan) are exempt: they legitimately restate
 *    a drug the plan names.
 *
 * Everything else — a cross-section NEAR-duplicate, a repeat with no determinable home — keeps the
 * TASK-1001 flag. Surviving sentences keep their original text and order.
 */
const DEMOGRAPHICS_SECTION = /\b(?:demographics?|identifiers?|identification|particulars)\b/;
const COMPLAINTS_SECTION = /\bcomplaints?\b/;
const HPI_SECTION = /\bhistory of (?:the )?(?:present(?:ing)? )?illness\b|\bhpi\b/;
const MEDICATION_SECTION = /\b(?:medications?|medicines?|drugs?)\b/;
const HISTORY_WORDS = /\b(?:previous|last|prior|past|history)\b/;
/** Identity words — what a demographics section legitimately holds. A lexicon of the rule, not a setting. */
const IDENTITY_TEXT =
  /\b(?:name[sd]?|age[sd]?|years?|yrs?|y\/o|year-old|sex|gender|male|female|man|woman|boy|girl|uhid|mrn|id|hospital (?:number|no)|registration|reg(?:istration)? no|dob|date of birth|born|address|phone|contact|occupation|employed|retired|marital|married|single|widow(?:ed|er)?|religion|education|language|resid(?:es|ent|ing)|lives|referred|referral|accompanied|informant|not (?:stated|supplied|discussed|mentioned|documented|recorded|provided|available))\b/i;

type HomeKind = 'demographics' | 'complaints' | 'hpi' | 'medication' | RoutableSectionKind;

function sectionWords(key: string, title: string): string {
  return ` ${`${key} ${title}`.toLowerCase().replace(/[_\-‐‑–]+/g, ' ')} `;
}

function homeKindOf(key: string, title: string): HomeKind | undefined {
  const words = sectionWords(key, title);
  if (DEMOGRAPHICS_SECTION.test(words)) return 'demographics';
  const routable = routableSectionKind(key, title);
  if (routable) return routable;
  if (HISTORY_WORDS.test(words)) return HPI_SECTION.test(words) ? 'hpi' : undefined;
  if (MEDICATION_SECTION.test(words)) return 'medication';
  if (COMPLAINTS_SECTION.test(words)) return 'complaints';
  return undefined;
}

function routeRepeatsToHome(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const kinds = new Map(compiled.sectionKeys.map((key) => [key, homeKindOf(key, titles.get(key) ?? key)]));
  const firstOf = (...wanted: HomeKind[]): string | undefined =>
    wanted.map((kind) => compiled.sectionKeys.find((key) => kinds.get(key) === kind)).find((key) => key !== undefined);
  const historyKey = (key: string) => HISTORY_WORDS.test(sectionWords(key, titles.get(key) ?? key));

  // The field each section's content arrives in: an addition, or a FIRST write (revision on an empty section).
  const fieldOf = (key: string): 'addition' | 'revision' | undefined => {
    const section = turn[key];
    if (!section) return undefined;
    if (section.revision !== undefined) {
      const before = existing.get(key) ?? '';
      return section.contradiction || (before.trim().length > 0 && !isNothingStatedPlaceholder(before)) ? undefined : 'revision';
    }
    return section.addition !== undefined ? 'addition' : undefined;
  };
  // Every section's sentence keys: what it already holds, plus what this turn writes there.
  const keysOf = new Map<string, Set<string>>();
  for (const key of compiled.sectionKeys) {
    const field = fieldOf(key);
    const texts = [existing.get(key) ?? '', field ? (turn[key]![field] ?? '') : ''];
    keysOf.set(key, new Set(texts.flatMap((text) => splitSentences(text).map((sentence) => normaliseForComparison(sentence.text)))));
  }
  const heldElsewhere = (key: string, sentenceKey: string) =>
    compiled.sectionKeys.some((other) => other !== key && keysOf.get(other)!.has(sentenceKey));
  // TASK-1078 item 2 (e2e r7) — the same order with a comma more or less ("four weeks, and come" /
  // "four weeks and come") is the same order: the wording key (`wordingTokens`) decides it too.
  const heldBy = (key: string | undefined, sentenceKey: string, text?: string) => {
    if (key === undefined || (existing.get(key) ?? '').length === 0) return false;
    const wording = text === undefined ? '' : wordingTokens(text).join(' ');
    return splitSentences(existing.get(key) ?? '').some(
      (s2) => normaliseForComparison(s2.text) === sentenceKey || (wording.split(' ').length >= 2 && wordingTokens(s2.text).join(' ') === wording),
    );
  };

  const next: Record<string, TurnSection> = { ...turn };
  const received = new Map<string, string[]>();
  let changed = false;
  for (const key of compiled.sectionKeys) {
    const field = fieldOf(key);
    if (!field) continue;
    const text = turn[key]![field] ?? '';
    const kind = kinds.get(key);
    const sentences = splitSentences(text);
    const kept: Sentence[] = [];
    for (const sentence of sentences) {
      const sentenceKey = normaliseForComparison(sentence.text);
      if (!isEligibleSentence(sentence.text) || sentenceKey.length === 0) {
        kept.push(sentence);
        continue;
      }
      const content = routableContentKind(sentence.text);
      if (kind === 'demographics' && !IDENTITY_TEXT.test(sentence.text)) {
        if (heldElsewhere(key, sentenceKey)) continue;
        const home =
          content === 'plan'
            ? firstOf('plan', 'medication')
            : content === 'orders'
              ? firstOf('follow-up', 'orders')
              : ROUTING_DOSE.test(sentence.text)
                ? firstOf('medication', 'plan')
                : firstOf('complaints', 'hpi');
        if (home && home !== key) {
          const list = received.get(home) ?? [];
          list.push(sentence.text);
          received.set(home, list);
          continue;
        }
      } else if (content && !historyKey(key)) {
        const home = content === 'plan' ? firstOf('plan') : firstOf('follow-up', 'orders');
        if (home && home !== key && heldBy(home, sentenceKey, sentence.text)) continue;
      }
      kept.push(sentence);
    }
    if (kept.length === sentences.length) continue;
    changed = true;
    const rest = kept
      .map((sentence) => `${sentence.text}${sentence.separator}`)
      .join('')
      .trim();
    if (rest.length === 0) delete next[key];
    else next[key] = { ...turn[key], [field]: rest };
  }
  for (const [home, list] of received) {
    const own = next[home]?.addition;
    const block = list.filter((text) => !heldBy(home, normaliseForComparison(text))).join(' ');
    if (block.length === 0) continue;
    next[home] = { ...next[home], addition: own ? `${own}\n\n${block}` : block };
  }
  return changed ? next : turn;
}

// =================================================================================================
// TASK-1022 (D-GROUND) — a CURRENT-visit section never takes a sentence only the reference supports
// =================================================================================================

/**
 * Which sections the grounding guard applies to, read from the key AND title like
 * `routableSectionKind` (keys vary per template). PRIOR wins: "Investigations (Previous vs Current)"
 * is a prior section, so the guard never touches it. A section matching neither list (Additional
 * Data, Presenting Complaints, Reports, Hospital Admissions) is left alone — the guard is
 * conservative by construction.
 */
const GROUNDING_PRIOR_SECTION = /\b(?:previous|last|prior|past|history)\b/;
/**
 * TASK-1079 r17 lane L (c, d) — a revisit template's sections that report what has CHANGED SINCE the last
 * visit ("Presenting Complaints & Updates", "Treatment History & Response"). They carry the word
 * "history" or none of the current-section words, so the guard used to skip them, and the earlier
 * visit's complaint and medicine list were written into them as today's (e2e r16, encounter 2). "Presenting"
 * wins over a "history" word; a section that is only a history stays prior.
 */
const GROUNDING_TODAY_REPORT_SECTION = /\b(?:presenting|updates?|response)\b/;
const GROUNDING_CURRENT_SECTION =
  /\b(?:new complaints?|current|exam|examinations?|vitals?|treatment|plan|follow ?up|instructions?|orders?|consent|education|counsell?ing)\b/;
/** A current section that is ALSO a results section may carry the TEST RESULTS lines unprompted. */
const GROUNDING_RESULTS_SECTION = /\b(?:investigations?|results?|reports?|labs?|laboratory)\b/;

/** `today-report`: a `current` section that reports what changed since the last visit — where the earlier visit gets restated. */
type GroundingSectionKind = 'current' | 'current-results' | 'today-report';

function groundingSectionKind(key: string, title: string): GroundingSectionKind | undefined {
  const words = ` ${`${key} ${title}`.toLowerCase().replace(/[_\-‐‑–]+/g, ' ')} `;
  const todayReport = GROUNDING_TODAY_REPORT_SECTION.test(words);
  const prior = GROUNDING_PRIOR_SECTION.test(words);
  const current = GROUNDING_CURRENT_SECTION.test(words);
  if (prior && !todayReport) return undefined;
  if (!current && !todayReport) return undefined;
  if (GROUNDING_RESULTS_SECTION.test(words)) return 'current-results';
  // A section the guard already judged ("Clinical Examination Updates") keeps its kind; one it skipped is new.
  return todayReport && (prior || !current) ? 'today-report' : 'current';
}

/**
 * Words that carry no clinical content: function words, and the provenance phrasing a model wraps
 * copied text in ("carried over from the earlier visit"). Excluded from BOTH support measures.
 */
const GROUNDING_STOPWORDS: ReadonlySet<string> = new Set(
  (
    'the and are was were for with from that this these those have has had been being will would can could should not but ' +
    'his her hers she him they them their you your our ours its into onto over under also then than some any all per each ' +
    'other such very most more less which what when where who whom whose there here about after before during while ' +
    'today morning afternoon evening earlier later visit visits carried patient doctor clinician ref noted stated ' +
    'reported documented recorded mentioned'
  ).split(' '),
);

/**
 * Words too generic to show on their own that the transcript mentions the SAME fact (units,
 * frequencies, routine qualifiers). They still count toward reference support; they do not count as
 * transcript grounding, or "Metformin 500 milligrams twice daily" would ground the morning's
 * "Aspirin 81 milligrams daily was planned".
 */
const GROUNDING_GENERIC: ReadonlySet<string> = new Set(
  (
    'milligram milligrams microgram micrograms gram grams millilitre millilitres milliliter milliliters tablet tablets ' +
    'daily twice once thrice times mouth oral dose doses week weeks day days month months hour hours ' +
    'plan planned planning start started starting continue continued continuing include included including'
  ).split(' '),
);

/** Reference support threshold: the share of a sentence's content tokens the reference carries. */
const GROUNDING_REFERENCE_COVERAGE = 0.75;

/** A text's content tokens, lower-cased: every number, and every word of 3+ letters not a stopword. */
function contentTokens(text: string): string[] {
  return (text.toLowerCase().match(MATCH_TOKEN) ?? []).filter(
    (token) => NUMBER_TOKEN.test(token) || (token.length >= 3 && !GROUNDING_STOPWORDS.has(token)),
  );
}

interface GroundingSource {
  readonly tokens: ReadonlySet<string>;
  /** TASK-1079 r17 lane L (c) — the content words, stemmed ({@link nearStem}); numbers are in `tokens`. */
  readonly stems: ReadonlySet<string>;
  readonly forms: readonly MatchForm[];
  /** TASK-1074 item 5 — the text itself, for the date rule. */
  readonly raw: string;
}

function groundingSource(text: string): GroundingSource {
  return {
    raw: text,
    tokens: new Set(contentTokens(text)),
    stems: new Set(
      contentTokens(text)
        .filter((token) => !NUMBER_TOKEN.test(token))
        .map(nearStem),
    ),
    forms: splitSentences(text)
      .filter((sentence) => isEligibleSentence(sentence.text))
      .map((sentence) => matchForm(sentence.text)),
  };
}

/** Grounded in the transcript: a shared number, or a shared distinctive (non-generic) word. */
function groundedInTranscript(tokens: readonly string[], transcript: ReadonlySet<string>): boolean {
  return tokens.some((token) => transcript.has(token) && (NUMBER_TOKEN.test(token) || !GROUNDING_GENERIC.has(token)));
}

/**
 * Supported by a reference text: the same sentence by the cross-section flag's own measure, or a
 * sentence whose content tokens the reference carries at {@link GROUNDING_REFERENCE_COVERAGE} with
 * EVERY number present — so a changed value is never "supported" by the old one.
 */
function supportedBy(sentence: string, tokens: readonly string[], source: GroundingSource): boolean {
  const form = matchForm(sentence);
  if (source.forms.some((candidate) => sentencesMatch(form, candidate))) return true;
  if (tokens.length === 0) return false;
  if (tokens.some((token) => NUMBER_TOKEN.test(token) && !source.tokens.has(token))) return false;
  const covered = tokens.filter((token) => source.tokens.has(token)).length;
  return covered / tokens.length >= GROUNDING_REFERENCE_COVERAGE;
}

interface GroundedText {
  readonly text: string;
  readonly dropped: number;
}

/**
 * `text` without the sentences only the reference supports. A sentence is DROPPED only when all of:
 * it is eligible (two words or more — the dedup's own rule); it shares no number and no distinctive
 * word with the transcript; and a reference text supports it. Everything else is kept verbatim, in
 * its original order and layout. Returns `text` itself when nothing is dropped.
 */
/** A written date (`17/07/2025`, `2025-07-17`, `17.07.25`). */
const GROUNDING_DATE = /\b\d{4}-\d{2}-\d{2}\b|(?<![\d/.-])\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g;

/**
 * TASK-1074 item 5 — the sentence states a DATE the transcript never says and a reference carries: the
 * clinic's dated note ("TG, ATG review with reports on 17/07/2025"), however many ordinary words
 * ("review") it shares with today's talk.
 */
function datedByReferenceOnly(sentence: string, references: readonly GroundingSource[], transcriptText: string): boolean {
  const dates = sentence.match(GROUNDING_DATE) ?? [];
  return dates.some((date) => !transcriptText.includes(date) && references.some((reference) => reference.raw.includes(date)));
}

/**
 * TASK-1079 r17 lane L (c, d) — the same-day EARLIER visit restated as today's. The D-GROUND rule above
 * drops a sentence only when it shares NO distinctive word with the transcript; a restated complaint
 * ("tightness in the chest for the last two days …") always shares "tightness" and "chest" with today's
 * "how is the chest tightness?", so it stood. A sentence is a RESTATEMENT of the earlier visit when that
 * visit carries it ({@link RESTATEMENT_PREQUEL_COVERAGE} of its stemmed words, every number of it) and
 * today's transcript carries less than {@link RESTATEMENT_TRANSCRIPT_COVERAGE} of them. A changed value
 * ("1000 mg" against "500 mg") is never a restatement, and a sentence of fewer than three words is left.
 */
const RESTATEMENT_PREQUEL_COVERAGE = 0.6;
const RESTATEMENT_TRANSCRIPT_COVERAGE = 0.5;

function restatesEarlierVisit(tokens: readonly string[], earlierVisit: GroundingSource, transcriptStems: ReadonlySet<string>): boolean {
  if (tokens.some((token) => NUMBER_TOKEN.test(token) && !earlierVisit.tokens.has(token))) return false;
  const stems = tokens.filter((token) => !NUMBER_TOKEN.test(token)).map(nearStem);
  if (stems.length < 3) return false;
  const share = (held: ReadonlySet<string>) => stems.filter((stem) => held.has(stem)).length / stems.length;
  return share(earlierVisit.stems) >= RESTATEMENT_PREQUEL_COVERAGE && share(transcriptStems) < RESTATEMENT_TRANSCRIPT_COVERAGE;
}

function withoutReferenceOnlySentences(
  text: string,
  references: readonly GroundingSource[],
  transcript: ReadonlySet<string>,
  transcriptText = '',
  earlierVisit?: { readonly source: GroundingSource; readonly transcriptStems: ReadonlySet<string> },
): GroundedText {
  const sentences = splitSentences(text);
  let dropped = 0;
  const kept = sentences.filter((sentence) => {
    if (!isEligibleSentence(sentence.text)) return true;
    if (datedByReferenceOnly(sentence.text, references, transcriptText)) {
      dropped += 1;
      return false;
    }
    const tokens = contentTokens(sentence.text);
    if (tokens.length === 0) return true;
    if (groundedInTranscript(tokens, transcript)) {
      if (!earlierVisit || !restatesEarlierVisit(tokens, earlierVisit.source, earlierVisit.transcriptStems)) return true;
      dropped += 1;
      return false;
    }
    if (!references.some((reference) => supportedBy(sentence.text, tokens, reference))) return true;
    dropped += 1;
    return false;
  });
  if (dropped === 0) return { text, dropped: 0 };
  return {
    text: kept
      .map((sentence) => `${sentence.text}${sentence.separator}`)
      .join('')
      .trim(),
    dropped,
  };
}

/**
 * Apply the grounding guard to a turn. A no-op (the SAME turn, count 0) without reference text. This
 * is a GROUNDING rule, not a duplicate rule: the TASK-1001 cross-section "flag, never drop" rule is
 * unchanged and still runs on whatever survives here.
 */
function withoutReferenceOnly(
  turn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  grounding: TurnGrounding,
): { readonly turn: ParsedTurn; readonly dropped: number } {
  const prequel = grounding.sameDayPrequel?.trim() ?? '';
  const results = grounding.testResults?.trim() ?? '';
  // TASK-1079 r13 lane V (d) — a set measured at THIS visit (undated, or today's) is today's reading, not reference.
  const clinicVitals = measuredVitalsOfThisVisit(grounding.clinicVitals) ? '' : (grounding.clinicVitals?.trim() ?? '');
  const previousVisits = grounding.previousVisits?.trim() ?? '';
  if (!prequel && !results && !clinicVitals && !previousVisits) return { turn, dropped: 0 };

  const prequelSource = prequel ? groundingSource(prequel) : undefined;
  const resultsSource = results ? groundingSource(results) : undefined;
  // TASK-1074 items 2 + 5 — the clinic's dated vitals and notes are reference in a current section too.
  const clinicSources = [clinicVitals, previousVisits].filter((text) => text.length > 0).map(groundingSource);
  const transcript = new Set(contentTokens(grounding.transcript));
  const earlierVisit = prequelSource
    ? { source: prequelSource, transcriptStems: new Set([...transcript].filter((token) => !NUMBER_TOKEN.test(token)).map(nearStem)) }
    : undefined;
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));

  let dropped = 0;
  const next: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    const kind = groundingSectionKind(key, titles.get(key) ?? key);
    if (!kind) {
      next[key] = section;
      continue;
    }
    // A results section may carry the TEST RESULTS lines; only the earlier visit is reference there.
    const references = [prequelSource, ...(kind !== 'current-results' ? [resultsSource, ...clinicSources] : [])].filter(
      (source): source is GroundingSource => source !== undefined,
    );
    if (references.length === 0) {
      next[key] = section;
      continue;
    }
    const addition =
      section.addition === undefined
        ? undefined
        : withoutReferenceOnlySentences(
            section.addition,
            references,
            transcript,
            grounding.transcript,
            kind === 'today-report' ? earlierVisit : undefined,
          );
    const revision =
      section.revision === undefined
        ? undefined
        : withoutReferenceOnlySentences(
            section.revision,
            references,
            transcript,
            grounding.transcript,
            kind === 'today-report' ? earlierVisit : undefined,
          );
    dropped += (addition?.dropped ?? 0) + (revision?.dropped ?? 0);
    const cleaned: TurnSection = {
      ...(addition?.text ? { addition: addition.text } : {}),
      ...(revision?.text ? { revision: revision.text } : {}),
      ...(section.contradiction && revision?.text ? { contradiction: section.contradiction } : {}),
    };
    if (cleaned.addition !== undefined || cleaned.revision !== undefined) next[key] = cleaned;
  }
  return { turn: next, dropped };
}

/**
 * TASK-1075 item 1 — an examination section keeps only the readings this encounter's transcript states
 * (`exam-vitals-guard.ts`); a reading only the same day's earlier visit states is written as that
 * visit's. Runs after the D-GROUND guard, on what is left of the turn.
 */
function withTodaysExamReadings(
  turn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  grounding: TurnGrounding,
): { readonly turn: ParsedTurn; readonly dropped: number } {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  // TASK-1079 r13 lane V (d) — the readings measured at THIS visit are today's, like the spoken ones.
  const measured = measuredVitalsOfThisVisit(grounding.clinicVitals);
  const input = {
    transcript: measured ? `${grounding.transcript}\n${measured}` : grounding.transcript,
    ...(grounding.sameDayPrequel ? { sameDayPrequel: grounding.sameDayPrequel } : {}),
  };
  let dropped = 0;
  let changed = false;
  const next: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    if (!isExamSection(key, titles.get(key) ?? key)) {
      next[key] = section;
      continue;
    }
    const addition = section.addition === undefined ? undefined : withTodaysReadingsOnly(section.addition, input);
    const revision = section.revision === undefined ? undefined : withTodaysReadingsOnly(section.revision, input);
    if (!addition?.changed && !revision?.changed) {
      next[key] = section;
      continue;
    }
    changed = true;
    dropped += (addition?.dropped ?? 0) + (revision?.dropped ?? 0);
    const cleaned: TurnSection = {
      ...(addition?.text ? { addition: addition.text } : {}),
      ...(revision?.text ? { revision: revision.text } : {}),
      ...(section.contradiction && revision?.text ? { contradiction: section.contradiction } : {}),
    };
    if (cleaned.addition !== undefined || cleaned.revision !== undefined) next[key] = cleaned;
  }
  return { turn: changed ? next : turn, dropped };
}

/**
 * TASK-1079 r13 lane V (b, d) — an examination section, after the readings guard:
 *
 * - (b) a reading today states (the transcript, or the set measured at this visit) and the earlier
 *   record does not carry loses an "Earlier record" mark ("General Exam: BP 150/95 mmHg (Earlier
 *   record)." in encounter 1, the BP read out that morning);
 * - a sentence that only restates readings the section already holds is not written again;
 * - (d) when the turn wrote the examination ("No vital has been stated in this encounter yet." in
 *   encounter 2, dropped as meta) and the visit's measured set is not in it yet, the measured readings
 *   are written there ("BP 142/90 mmHg, HR 78 bpm.").
 */
function withMeasuredVitalsInExam(
  turn: ParsedTurn,
  rawTurn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  existing: ReadonlyMap<string, string>,
  grounding: TurnGrounding,
): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const examKeys = compiled.sectionKeys.filter((key) => isExamSection(key, titles.get(key) ?? key));
  if (examKeys.length === 0) return turn;
  const measured = measuredVitalsOfThisVisit(grounding.clinicVitals);
  const numbers = (text: string) => new Set(text.match(/\d+(?:\.\d+)?/g) ?? []);
  const today = numbers(`${grounding.transcript}\n${measured ?? ''}`);
  const clinicVitals = grounding.clinicVitals ?? '';
  const record = numbers(`${grounding.previousVisits ?? ''}\n${clinicVitals && vitalsAreHistory(clinicVitals) ? clinicVitals : ''}`);

  const next: Record<string, TurnSection> = { ...turn };
  let changed = false;
  for (const key of examKeys) {
    const section = turn[key];
    if (!section) continue;
    const kept: MutableTurnSection = { ...section };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const unmarked = withoutEarlierRecordOnTodaysReadings(value, today, record);
      // A revision replaces the stored text, so only an addition is judged against it.
      const text = field === 'addition' ? withoutRestatedReadings(unmarked, existing.get(key) ?? '') : unmarked;
      if (text === value) continue;
      changed = true;
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
    else delete next[key];
  }

  const home = examKeys.find((key) => rawTurn[key] !== undefined);
  if (measured && home) {
    const section = next[home] ?? {};
    const held = readingKeysOf([existing.get(home) ?? '', section.addition ?? '', section.revision ?? ''].join('\n'));
    const missing = measured.split(', ').filter((reading) => ![...readingKeysOf(reading)].every((readingKey) => held.has(readingKey)));
    if (missing.length > 0) {
      changed = true;
      const line = `${missing.join(', ')}.`;
      const before = existing.get(home) ?? '';
      // As `withStatedAllergies`: beside a rewrite the fold will refuse, the line lands as an addition.
      const refusable = section.revision !== undefined && !section.contradiction && before.trim().length > 0 && !isNothingStatedPlaceholder(before);
      next[home] =
        section.revision !== undefined && !refusable
          ? { ...section, revision: `${section.revision.trim()} ${line}`.trim() }
          : { ...section, addition: section.addition?.trim() ? `${section.addition.trim()} ${line}` : line };
    }
  }
  return changed ? next : turn;
}

/**
 * TASK-1079 item 4 (e2e r8) — "ECG is normal and the troponin is 12" stood in Physical Examination as
 * well as under the results. An investigation is not an examination finding: such a sentence is taken
 * out of an examination section and written under the template's results section (the dedup then drops
 * it when that section already states it); a template with no results section keeps it in the
 * examination (nowhere else to put it). A sentence holding a vital reading stays (the exam-readings guard owns it).
 */
const INVESTIGATION_SENTENCE =
  /\b(?:ecg|ekg|troponins?|x-?rays?|mri|ct scan|echo(?:cardiogram|cardiography)?|ultrasound|usg|hba1c|creatinine|blood tests?|lab(?:s| results?)|culture|biopsy|scan)\b/i;
const RESULTS_SECTION = /\b(?:investigations?|results?|labs?|laboratory|diagnostics?|tests?)\b/;
/** A sentence that interprets the result (an impression), not merely states it, stays where the model put it. */
const INTERPRETED_RESULT = /\b(?:so|likely|because|therefore|suggest\w*|consistent|probably)\b/i;
const VITAL_READING = /\b(?:bp|blood pressure|pulse|heart rate|hr|rr|temp(?:erature)?|spo2|saturation|weight|height)\b/i;

/**
 * TASK-1079 r9 lane V (b) — an EXAMINATION sub-heading of the template ("General Exam:", "**Local
 * exam:**") written in front of a result. e2e r9 (encounter 2) wrote "Investigations (Previous vs
 * Current): General Exam: ECG was normal and troponin was 12, which is normal." — the result in the
 * right section, labelled as an examination finding. The label comes off a sentence that states an
 * investigation and no vital reading, in whichever section it stands; an examination finding under its
 * sub-heading ("General Exam: chest clear") is untouched.
 */
const EXAM_SUBHEADING_SOURCE = String.raw`\*{0,2}\b(?:general|local|systemic|physical|clinical)\s+exam(?:ination)?(?:\s+findings)?\*{0,2}\s*:\s*\*{0,2}\s*`;
const EXAM_SUBHEADING = new RegExp(EXAM_SUBHEADING_SOURCE, 'i');

function isResultStatement(sentence: string): boolean {
  return INVESTIGATION_SENTENCE.test(sentence) && !VITAL_READING.test(sentence);
}

/**
 * TASK-1079 r13 lane V (b) — a VITALS line too: "General Exam: BP 150/95 mmHg." is the reading itself.
 * A finding under the sub-heading ("General Exam: Chest clear.") states no reading and keeps it.
 */
function isVitalsStatement(sentence: string): boolean {
  return VITAL_READING.test(sentence) && /\d/.test(sentence);
}

/** `sentence` without an examination sub-heading when it states a result or a vital reading; itself otherwise. */
function withoutExamSubheading(sentence: string): string {
  if (!EXAM_SUBHEADING.test(sentence) || !(isResultStatement(sentence) || isVitalsStatement(sentence))) return sentence;
  return capitalised(sentence.replace(new RegExp(EXAM_SUBHEADING_SOURCE, 'gi'), '').trim());
}

/** `text` with {@link withoutExamSubheading} applied per sentence; `text` itself when nothing changes. */
function withoutExamSubheadings(text: string): string {
  if (!EXAM_SUBHEADING.test(text)) return text;
  const sentences = splitSentences(text);
  const rewritten = sentences.map((sentence) => withoutExamSubheading(sentence.text));
  if (rewritten.every((sentence, index) => sentence === sentences[index]!.text)) return text;
  return rewritten
    .map((sentence, index) => `${sentence}${sentences[index]!.separator}`)
    .join('')
    .trim();
}

/** `section` with {@link withoutExamSubheadings} applied to both fields; `section` itself when nothing changes. */
function withoutExamSubheadingsIn(section: TurnSection): TurnSection {
  const addition = section.addition === undefined ? undefined : withoutExamSubheadings(section.addition);
  const revision = section.revision === undefined ? undefined : withoutExamSubheadings(section.revision);
  if (addition === section.addition && revision === section.revision) return section;
  return { ...section, ...(addition !== undefined ? { addition } : {}), ...(revision !== undefined ? { revision } : {}) };
}

function withoutInvestigationsInExam(turn: ParsedTurn, compiled: CompiledDocumentTemplate): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const home = compiled.sectionKeys.find((key) => {
    const title = titles.get(key) ?? key;
    return !isExamSection(key, title) && RESULTS_SECTION.test(sectionWords(key, title));
  });
  const moved: string[] = [];
  let changed = false;
  const next: Record<string, TurnSection> = {};
  for (const [key, written] of Object.entries(turn)) {
    const exam = isExamSection(key, titles.get(key) ?? key);
    // TASK-1079 r13 lane V (b) — in the examination too, a reading / result loses the sub-heading.
    const section = exam ? withoutExamSubheadingsIn(written) : written;
    if (section !== written) changed = true;
    // TASK-1079 r9 (b) — outside the examination, only the sub-heading comes off.
    // A template with no results section has nowhere else to put a result: the exam keeps it.
    if (!exam || !home) {
      if (exam) {
        next[key] = section;
        continue;
      }
      const addition = section.addition === undefined ? undefined : withoutExamSubheadings(section.addition);
      const revision = section.revision === undefined ? undefined : withoutExamSubheadings(section.revision);
      if (addition === section.addition && revision === section.revision) {
        next[key] = section;
        continue;
      }
      changed = true;
      next[key] = {
        ...section,
        ...(addition !== undefined ? { addition } : {}),
        ...(revision !== undefined ? { revision } : {}),
      };
      continue;
    }
    const kept: MutableTurnSection = { ...section };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      const survivors = sentences.filter((sentence) => {
        const investigation = isResultStatement(sentence.text) && !INTERPRETED_RESULT.test(sentence.text);
        // TASK-1079 r9 (b) — moved without the examination sub-heading it was written under.
        if (investigation) moved.push(withoutExamSubheading(sentence.text.trim()));
        return !investigation;
      });
      if (survivors.length === sentences.length) continue;
      changed = true;
      const text = survivors
        .map((sentence) => `${sentence.text}${sentence.separator}`)
        .join('')
        .trim();
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
  }
  if (!changed) return turn;
  if (moved.length > 0 && home) {
    const holder = next[home];
    const carried = moved.join(' ');
    next[home] = holder?.addition !== undefined ? { ...holder, addition: `${holder.addition} ${carried}` } : { ...holder, addition: carried };
  }
  return next;
}

/**
 * TASK-1079 r15 lane V (d) — e2e r15 (encounter 2): one turn wrote "HbA1c … 9.2%, indicating diabetes is
 * not well controlled …" into Presenting Complaints & Updates, Treatment History & Response AND New
 * Findings & Complications. A RESULT (a test named with its value — {@link isResultStatement} plus a
 * number or a normal/abnormal reading — never an order for one) stands ONCE, in the results: the
 * investigations section(s), then a findings section.
 *  - Outside them (complaints, history of illness, treatment response …) a result the results already
 *    hold (stored or this turn: every number of it and a word of the test, or most of its words) is
 *    dropped. One they do not hold stays where it was written (nothing is lost).
 *  - In a findings section, a result an investigations section already holds is dropped.
 * Never touched: examination (its own guard), plan / follow-up / orders, a review of the previous visit
 * (the tests that visit ordered are its subject), past history and the clinic record, diagnosis,
 * education. A template with no results section keeps everything.
 */
const FINDINGS_SECTION = /\bfindings?\b/;
const RESULT_IS_NOT_SOURCE_SECTION =
  /\b(?:diagnos\w*|impressions?|assessments?|education|counsel\w*|consent|demographics?|identifiers?|review|previous|prior|last|past|medical history)\b/;
const RESULT_VALUE = /\d|\b(?:normal|abnormal|raised|elevated|negative|positive|unremarkable|clear)\b/i;
const TEST_ORDER = /\b(?:order\w*|request\w*|arrang\w*|book\w*|refer\w*|schedul\w*|will|(?:is|are) to be|plann\w*|repeat\w*|pending|awaited)\b/i;

function isStatedResult(sentence: string): boolean {
  return isResultStatement(sentence) && RESULT_VALUE.test(sentence) && !TEST_ORDER.test(sentence) && !isClinicRecordSentence(sentence);
}

function resultCovers(held: PlanForm, candidate: PlanForm): boolean {
  if (candidate.numbers.size === 0) return planCovers(held, candidate);
  if (![...candidate.numbers].every((number) => held.numbers.has(number))) return false;
  return [...candidate.stems].some((stem) => held.stems.has(stem) && !PLAN_COMMON_STEMS.has(stem));
}

function withResultsOnceInResults(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const words = (key: string) => sectionWords(key, titles.get(key) ?? key);
  const exam = (key: string) => isExamSection(key, titles.get(key) ?? key);
  const planKind = (key: string) =>
    isPlanNegativeSection(key, titles.get(key) ?? key) || routableSectionKind(key, titles.get(key) ?? key) !== undefined;
  const investigations = compiled.sectionKeys.filter((key) => !exam(key) && !planKind(key) && RESULTS_SECTION.test(words(key)));
  const findings = compiled.sectionKeys.filter(
    (key) => !exam(key) && !planKind(key) && !investigations.includes(key) && FINDINGS_SECTION.test(words(key)),
  );
  if (investigations.length === 0 && findings.length === 0) return turn;

  const formsOf = (keys: readonly string[]): PlanForm[] =>
    keys.flatMap((key) =>
      [existing.get(key) ?? '', turn[key]?.addition ?? '', turn[key]?.revision ?? ''].flatMap((text) =>
        splitSentences(text)
          .filter((sentence) => isEligibleSentence(sentence.text) && isStatedResult(sentence.text))
          .map((sentence) => planForm(sentence.text)),
      ),
    );
  const heldInvestigations = formsOf(investigations);
  const heldAll = [...heldInvestigations, ...formsOf(findings)];
  if (heldAll.length === 0) return turn;

  const next: Record<string, TurnSection> = { ...turn };
  let changed = false;
  for (const [key, section] of Object.entries(turn)) {
    if (investigations.includes(key) || exam(key) || planKind(key) || RESULT_IS_NOT_SOURCE_SECTION.test(words(key))) continue;
    const held = findings.includes(key) ? heldInvestigations : heldAll;
    if (held.length === 0) continue;
    const kept: MutableTurnSection = { ...section };
    let touched = false;
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      // A sentence continuing a clinic-record run on the same line is the record, not today's result.
      let inRecord = false;
      const survivors = sentences.filter((sentence, index) => {
        const continues = inRecord && index > 0 && !/\n/.test(sentences[index - 1]!.separator);
        inRecord = isClinicRecordSentence(sentence.text) || continues;
        if (inRecord || !isEligibleSentence(sentence.text) || !isStatedResult(sentence.text)) return true;
        const form = planForm(sentence.text);
        return !held.some((candidate) => resultCovers(candidate, form));
      });
      if (survivors.length === sentences.length) continue;
      touched = true;
      const text = survivors
        .map((sentence) => `${sentence.text}${sentence.separator}`)
        .join('')
        .trim();
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    if (!touched) continue;
    changed = true;
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
    else delete next[key];
  }
  return changed ? next : turn;
}

// =================================================================================================
// TASK-1079 r9 lane V (a) — a "no plan" negative never stands beside a stated plan
// =================================================================================================

/**
 * e2e r9 (encounter 2): the only live turn ran with the doctor's "I am increasing Metformin to one
 * thousand milligrams twice daily" and "I am also starting amlodipine 5mg once daily" in its
 * transcript, and Plan of Care – Current read "No plan was made today." — the template's own guidance
 * ("If no plan was made today, omit this heading") written as content. In the CURRENT plan section
 * (never the review of the previous plan), while the encounter's transcript states a plan item (a
 * first-person order, the same lexicon that restates a speaker-voiced order): a "no plan" negative is
 * dropped, a stored one is replaced rather than appended beside, and when the section would otherwise
 * be left with nothing, the orders the doctor stated are written there in note voice.
 *
 * Narrow like the placeholder patterns: a sentence is a negative only when its WHOLE normalised text
 * says no plan / no changes / no treatment was made — "No chest pain" or "No new medications were
 * started" are not plan negatives.
 */
const CURRENT_PLAN_SECTION = /\b(?:plan|management|orders?)\b/;
const NOT_CURRENT_PLAN_SECTION = /\b(?:previous|prior|review|adherence|last|earlier|history)\b/;
const NO_PLAN_QUALIFIER =
  '(?:(?:new|further|specific|definite|definitive|current|active|treatment|management|medical|other|additional|significant) )*';
const NO_PLAN_NOUN = '(?:plans?|changes?|management|treatment|orders?|interventions?)';
const NO_PLAN_VERB =
  '(?:made|discussed|stated|given|formulated|established|documented|outlined|decided|agreed|set|recorded|mentioned|planned|advised|initiated|started|ordered|recommended|done)';
const NO_PLAN_WHEN =
  '(?: (?:today|at this visit|during this visit|for today|this visit|in this encounter|during this encounter|at this time|at present|currently|yet))?';
const NO_PLAN_PATTERNS: readonly RegExp[] = [
  // "No plan was made today", "No changes to the plan were made", "There were no treatment changes".
  new RegExp(
    `^(?:there (?:was|were|is|are|has been|have been) )?no ${NO_PLAN_QUALIFIER}${NO_PLAN_NOUN}(?: of care)?` +
      `(?: (?:to|in|for) (?:the )?(?:plan|management|treatment|medications?)(?: of care)?)?(?: ${PLACEHOLDER_COPULA}${NO_PLAN_VERB})?${NO_PLAN_WHEN}$`,
  ),
  // "A plan was not made today", "The management plan has not been discussed".
  new RegExp(`^(?:a |the )?${NO_PLAN_QUALIFIER}plan(?: of care)? ${PLACEHOLDER_COPULA}not (?:yet )?(?:been )?${NO_PLAN_VERB}${NO_PLAN_WHEN}$`),
  // "Plan: none", "Plan of care: no new plan".
  /^plan(?: of care)?(?: \(?current\)?)?: ?(?:none|nil|no (?:new )?plan|not (?:made|stated|discussed))$/,
];

function isCurrentPlanSection(key: string, title: string): boolean {
  const words = sectionWords(key, title);
  return CURRENT_PLAN_SECTION.test(words) && !NOT_CURRENT_PLAN_SECTION.test(words);
}

function isNoPlanSentence(sentence: string): boolean {
  const form = placeholderForm(sentence);
  return NO_PLAN_PATTERNS.some((pattern) => pattern.test(form));
}

/** `text` without its "no plan" sentences; `text` itself when there is none, `''` when nothing is left. */
function withoutNoPlanSentences(text: string): string {
  const sentences = splitSentences(text);
  const kept = sentences.filter((sentence) => !isNoPlanSentence(sentence.text));
  if (kept.length === sentences.length) return text;
  return kept
    .map((sentence) => `${sentence.text}${sentence.separator}`)
    .join('')
    .trim();
}

/** Where run-together utterances meet a conversational reply ("… for the blood pressure Okay, Dr., should I …"). */
const UTTERANCE_REPLY_BOUNDARY = /\s+(?=(?:okay|ok|alright|all right|yes|yeah|thank you|thanks)\b)/i;
/** What still speaks after {@link inNoteVoice}: such a fragment is not written into the note. */
const STILL_SPEAKING = /\b(?:i|me|my|we|us|our)\b/i;

/**
 * The plan items the encounter's transcript states — its first-person orders — in note voice, in the
 * order spoken. Empty when the transcript states none.
 */
function statedPlanItems(transcript: string): string[] {
  const items: string[] = [];
  for (const sentence of splitSentences(transcript)) {
    for (const fragment of sentence.text.split(UTTERANCE_REPLY_BOUNDARY)) {
      if (!FIRST_PERSON_ORDER.test(fragment) || /\?\s*$/.test(fragment)) continue;
      let voiced = inNoteVoice(fragment.replace(CONVERSATIONAL_LEAD, '').trim());
      // TASK-1079 r15 lane V (c) — "… but we need tests I am ordering an ECG …": the run-together talk
      // before the first order still speaks; the orders from there on are the plan.
      if (voiced && STILL_SPEAKING.test(voiced)) voiced = inNoteVoice(fragment.slice(FIRST_PERSON_ORDER.exec(fragment)!.index));
      if (!voiced || STILL_SPEAKING.test(voiced)) continue;
      items.push(/[.!]$/.test(voiced) ? voiced : `${voiced}.`);
    }
  }
  return items;
}

interface StatedPlanGuarded {
  readonly turn: ParsedTurn;
  /**
   * Plan / follow-up sections whose STORED text loses its "no plan" negatives, with the body that is
   * left: `''` when the stored text was only a negative the stated plan now replaces (r9), the rest of
   * the stored text when a negative stood beside a plan (TASK-1079 r14 lane V (c)). The fold writes a
   * section listed here with `replace`.
   */
  readonly cleanedBases: ReadonlyMap<string, string>;
}

/**
 * TASK-1079 r14 lane V (c) — the sections a "no plan" negative is judged in: the current plan section
 * (r9) and a follow-up section, which a small model fills with the same template line.
 */
function isPlanNegativeSection(key: string, title: string): boolean {
  return (
    isCurrentPlanSection(key, title) || (routableSectionKind(key, title) === 'follow-up' && !NOT_CURRENT_PLAN_SECTION.test(sectionWords(key, title)))
  );
}

/** Text that states something: not empty, not a placeholder, not a "no plan" negative. */
function statesSomething(text: string | undefined): boolean {
  return splitSentences(text ?? '').some((sentence) => !isPlaceholderSentence(sentence.text) && !isNoPlanSentence(sentence.text));
}

function withStatedPlanOverNegatives(
  turn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  existing: ReadonlyMap<string, string>,
  transcript: string,
): StatedPlanGuarded {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const home = compiled.sectionKeys.find((key) => isCurrentPlanSection(key, titles.get(key) ?? key));
  const judged = compiled.sectionKeys.filter((key) => isPlanNegativeSection(key, titles.get(key) ?? key));
  const cleanedBases = new Map<string, string>();
  if (judged.length === 0) return { turn, cleanedBases };
  // TASK-1079 r14 lane V (c) — "the transcript has orders": a first-person order anywhere in it, whether
  // or not it restates cleanly in note voice (r14: the orders ran together with the patient's question).
  const ordersStated = FIRST_PERSON_ORDER.test(transcript);
  let items: string[] | undefined;
  let next: Record<string, TurnSection> = { ...turn };
  let changed = false;
  for (const key of judged) {
    const section = turn[key];
    const stored = existing.get(key) ?? '';
    const storedRest = withoutNoPlanSentences(stored);
    const storedNegative = storedRest !== stored;
    const addition = section?.addition === undefined ? undefined : withoutNoPlanSentences(section.addition);
    const revision = section?.revision === undefined ? undefined : withoutNoPlanSentences(section.revision);
    const turnNegative = addition !== section?.addition || revision !== section?.revision;
    if (!storedNegative && !turnNegative) continue;
    // The negative stands only while nothing contradicts it: no plan statement in the section (stored
    // or this turn) and no order in the transcript.
    const planStated = statesSomething(storedRest) || statesSomething(addition) || statesSomething(revision);
    if (!planStated && !ordersStated) continue;

    const contribution: MutableTurnSection = {
      ...(addition ? { addition } : {}),
      ...(revision ? { revision } : {}),
      ...(section?.contradiction && revision ? { contradiction: section.contradiction } : {}),
    };
    // r9 — the current plan section left with nothing: the orders the doctor stated, in note voice.
    if (key === home && !contribution.addition && !contribution.revision && storedRest.trim().length === 0) {
      items ??= statedPlanItems(transcript);
      const unwritten = items.filter((item) => !orderAlreadyWritten(item, storedRest));
      if (unwritten.length > 0) contribution.addition = unwritten.join(' ');
    }
    const contributes = contribution.addition !== undefined || contribution.revision !== undefined;
    if (turnNegative || contributes !== (section !== undefined)) {
      changed = true;
      if (contributes) next[key] = contribution;
      else {
        const { [key]: _dropped, ...rest } = next;
        next = rest;
      }
    }
    // A stored negative goes when the section keeps or gains something to say; never to an empty body.
    if (storedNegative && (storedRest.trim().length > 0 || contributes)) cleanedBases.set(key, storedRest);
  }
  return { turn: changed ? next : turn, cleanedBases };
}

/**
 * TASK-1079 r15 lane V (c) — e2e r15 (encounter 1): the doctor said "I am ordering an ECG and a troponin
 * blood test today, and an HbA1c for your diabetes" and "I am also starting Aspirin 75mg once daily after
 * food", and the one turn that wrote Plan of Care wrote only the safety net ("Very important if the chest
 * pain comes at rest. Do not wait"). The r9 writer added the stated orders only where the plan would
 * otherwise be empty or a "no plan" negative. Here: when this turn writes the CURRENT plan section, the
 * orders the transcript states ({@link statedPlanItems}) that the plan-kind sections (the current plan,
 * the follow-up and the orders section — stored and this turn) do not already name are added beside what
 * the turn wrote.
 *
 * TASK-1079 r17 lane L (a) — e2e r16 (encounter 1) wrote "Starting Aspirin 75mg once daily after food.
 * Very important if the chest pain comes at rest." and the ECG / troponin / HbA1c order was lost again:
 * the r15 rule stood down for a plan that held ANY order (the aspirin). It now judges order by order — a
 * plan that names one stated order still lacks the others — and counts the follow-up / orders sections as
 * the plan too, so a referral written there is not added to the plan as well.
 */
function withStatedOrdersInPlan(
  turn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  existing: ReadonlyMap<string, string>,
  grounding: TurnGrounding,
): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const titleOf = (key: string) => titles.get(key) ?? key;
  const home = compiled.sectionKeys.find((key) => isCurrentPlanSection(key, titleOf(key)));
  if (!home) return turn;
  // TASK-1092 lane N2 (F9 e) — every turn that writes something, not only one that writes the plan: e2e
  // r17 rerun encounter 2's last turns wrote Treatment History and Education, and the amlodipine, the
  // stress test, the diet advice, the follow-up and the safety net never reached the live note.
  // TASK-1092 lane W3C (N8) — and a turn that writes nothing at all: e2e r18 encounter 2's model stayed
  // quiet for its last 28 flushes (repetition pressure) and no order was ever restated. The coverage
  // below still adds only what the plan and education do not already carry, so a turn with nothing to
  // restate stays an empty turn (`next === turn`, no write).
  const planKeys = compiled.sectionKeys.filter(
    (key) =>
      key === home || (routableSectionKind(key, titleOf(key)) !== undefined && !NOT_CURRENT_PLAN_SECTION.test(sectionWords(key, titleOf(key)))),
  );
  const followUp = planKeys.find((key) => routableSectionKind(key, titleOf(key)) === 'follow-up') ?? home;
  const educationKeys = compiled.sectionKeys.filter((key) => EDUCATION_SECTION.test(sectionWords(key, titleOf(key))) && !planKeys.includes(key));
  const textsOf = (keys: readonly string[]) => keys.flatMap((key) => [existing.get(key) ?? '', turn[key]?.addition ?? '', turn[key]?.revision ?? '']);
  const planText = textsOf(planKeys).join('\n');
  // One item per ORDER: a run-together utterance ("… an HbA1c for diabetes I am also starting Aspirin …")
  // restates as one item, and one order of it already in the plan must not hide the other.
  // TASK-1092 lane N2 (F9 e) — utterance by utterance when the caller supplied them: ASR finals carry no
  // closing stop, so the joined transcript ran "… starting amlodipine 5mg once daily Will the amlodipine
  // make me dizzy?" into ONE sentence, which ends in "?" and was read as a question.
  const orderSources = grounding.utterances?.length ? grounding.utterances.map((utterance) => utterance.text) : [grounding.transcript];
  const orders = orderSources
    .flatMap((source) => statedPlanItems(source))
    .flatMap((item) => splitSentences(item).map((sentence) => sentence.text.trim()))
    .filter((item) => item.length > 0)
    // TASK-1092 lane N2 (F9 e) — "Because the sugars are high, increasing Metformin …": the order behind
    // a lead clause opens the item, the clause follows it.
    .map(withOrderFirst)
    // A run-together utterance leaves sentences that are not orders ("And pulse is 88."): only a
    // sentence that opens with the ordering verb itself (note voice: "Ordering …", "Starting …") is one.
    .filter((item) => new RegExp(`^${CLINICIAN_ACTION}[a-z]*\\b`, 'i').test(item))
    .map((item) => (/[.!]$/.test(item) ? item : `${item}.`))
    .filter((item) => !orderAlreadyWritten(item, planText));
  // TASK-1092 lane N2 (F9 a, e) — and the doctor's advice, follow-up and safety net, which the plan and
  // the education (stored and this turn) do not already carry.
  const held = new Set(stemsOf(textsOf([...planKeys, ...educationKeys]).join('\n')));
  const heldEmergency = textsOf([...planKeys, ...educationKeys]).some((text) => EMERGENCY_DESTINATION.test(text));
  for (const item of orders) for (const stem of stemsOf(item)) held.add(stem);
  const toHome: string[] = [...orders];
  const toFollowUp: string[] = [];
  for (const advice of statedAdvice(grounding)) {
    if (adviceAlreadyWritten(advice, held, heldEmergency)) continue;
    (advice.kind === 'advice' ? toHome : toFollowUp).push(advice.text);
    for (const stem of stemsOf(advice.text)) held.add(stem);
  }
  let next: ParsedTurn = turn;
  for (const [key, lines] of [
    [home, toHome],
    [followUp, toFollowUp],
  ] as const) {
    if (lines.length === 0) continue;
    const section = next[key] ?? {};
    const line = lines.join(' ');
    const contribution: TurnSection =
      section.revision !== undefined && section.addition === undefined
        ? { ...section, revision: `${section.revision.trim()} ${line}` }
        : { ...section, addition: section.addition?.trim() ? `${section.addition.trim()} ${line}` : line };
    next = { ...next, [key]: contribution };
  }
  return next;
}

/**
 * TASK-1092 wave-5 lane C (N8/F9) — e2e r19 rerun: encounter 2's live note froze at 1171 chars from utt-34
 * to utt-45 (flushes 8-10: `appended=0 refused=10 dropped=19`, repetition pressure) with no metformin
 * increase, no 4-week review and no emergency-department advice, and encounter 1's plan never got the
 * stairs advice, the return visit or the safety net. {@link withStatedOrdersInPlan} judged "already
 * written" against the RAW turn: a plan the model rewrote without a contradiction counted as naming the
 * orders, and the restated orders appended to that rewrite were then refused with it. Here the same
 * coverage is judged against the note the fold actually left (`folded`); what it still lacks is added to
 * the turn as an ADDITION (beside a refused rewrite, which the fold salvages), or to a justified revision,
 * and the caller folds again. `undefined` when there is nothing to add.
 */
function withCoverageTopUp(
  turn: ParsedTurn,
  folded: readonly LiveSummarySectionDto[],
  compiled: CompiledDocumentTemplate,
  grounding: TurnGrounding,
): ParsedTurn | undefined {
  const missing = withStatedOrdersInPlan({}, compiled, priorByKey(folded, compiled), grounding);
  const keys = Object.keys(missing);
  if (keys.length === 0) return undefined;
  let next: ParsedTurn = turn;
  for (const key of keys) {
    const line = missing[key]?.addition?.trim();
    if (!line) continue;
    const own = next[key] ?? {};
    const contribution: TurnSection =
      own.revision !== undefined && own.contradiction
        ? { ...own, revision: `${own.revision.trim()} ${line}` }
        : { ...own, addition: own.addition?.trim() ? `${own.addition.trim()} ${line}` : line };
    next = { ...next, [key]: contribution };
  }
  return next === turn ? undefined : next;
}

/** `Because the sugars are high, increasing X …` → `Increasing X …, because the sugars are high.` */
function withOrderFirst(item: string): string {
  if (new RegExp(`^${CLINICIAN_ACTION}[a-z]*\\b`, 'i').test(item)) return item;
  const order = new RegExp(`^([^,;]{3,80}),\\s+(${CLINICIAN_ACTION}[a-z]*\\b.*?)[.!]?$`, 'i').exec(item);
  if (!order) return item;
  const lead = order[1]!.trim();
  const leadVoiced = /^\p{Lu}\p{Lu}/u.test(lead) ? lead : lead.replace(/^\p{Lu}/u, (letter) => letter.toLowerCase());
  return `${capitalised(order[2]!.trim())}, ${leadVoiced}.`;
}

/**
 * TASK-1092 lane N2 (F9 a, e) — the doctor's own advice, follow-up and safety net, in note voice. Read
 * only from the utterances the CLINICIAN spoke ({@link TurnGrounding.utterances}): without speaker labels
 * a "please …" could be anyone's, and nothing is guessed. Question sentences of an utterance are not part
 * of it. Kinds:
 *  - `safety-net` — {@link SAFETY_NET_ADVICE} ("go straight to the emergency department", "very important
 *    if …");
 *  - `follow-up` — {@link ROUTING_ORDER} ("review in 4 weeks", "come back with the results");
 *  - `advice` — "please <do something>" ("Please cut down on sweets and rice and walk 30 minutes daily").
 * Courtesies ("please sit down", "please have a seat") are none of them. An utterance that still speaks
 * after restating (`I`, `me`, `my`, `we` …) is not written.
 */
type AdviceKind = 'safety-net' | 'follow-up' | 'advice';
interface StatedAdvice {
  readonly kind: AdviceKind;
  readonly text: string;
}
const ADVICE_PLEASE = /^please\s+(?!(?:sit|have a seat|take a seat|come in|lie down|wait|tell me|let me|go ahead)\b)/i;
const ADVICE_LEAD = /^(?:(?:but|and|so|also|now|then|okay|ok|alright|right|good|fine)\b[\s,.!]*)+/i;
const ADVICE_IMPERATIVE = /^(?:come|go|call|return|avoid|walk|use|cut|stop|keep|bring|attend|seek|do not|don't)\b/i;
const EMERGENCY_DESTINATION = /\b(?:emergency|casualty|ambulance)\b/i;
const SECOND_PERSON_VERB: Readonly<Record<string, string>> = {
  feel: 'feels',
  get: 'gets',
  have: 'has',
  need: 'needs',
  are: 'is',
  notice: 'notices',
  develop: 'develops',
  experience: 'experiences',
};
/** Words an advice line shares with any other advice: never what decides it is already written. */
const ADVICE_FILLER: ReadonlySet<string> = new Set(['advised', 'advise', 'advice', 'patient', 'please'].map(nearStem));
const ADVICE_HELD_SHARE = 0.6;

/** TASK-1092 wave-5 lane C (F9) — "until we have the results" is the doctor speaking: the note says "until the results are available". */
function inAdviceVoice(text: string): string {
  return text
    .replace(/\s+to me\b/gi, '')
    .replace(/\buntil we (?:have|get|see) (?:the )?results\b/gi, 'until the results are available')
    .replace(
      /\byou (feel|get|have|need|are|notice|develop|experience)\b/gi,
      (_, verb: string) => `the patient ${SECOND_PERSON_VERB[verb.toLowerCase()]}`,
    )
    .replace(/\byour\s+/gi, '')
    .replace(/\byou\b/gi, 'the patient')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function statedAdvice(grounding: TurnGrounding): StatedAdvice[] {
  const utterances = grounding.utterances;
  if (!utterances || !utterances.some(isLabelledUtterance)) return [];
  const found: StatedAdvice[] = [];
  for (const utterance of utterances) {
    if (!isClinicianUtterance(utterance)) continue;
    const parts = splitSentences(utterance.text)
      .map((sentence) => sentence.text.trim())
      // "Do not wait" opens like a question ("Do …") and is the instruction itself.
      .filter((text) => text.length > 0 && (!isQuestionUtterance(text) || (!/\?/.test(text) && /^(?:do not|don't)\b/i.test(text))))
      .map((text, index) => (index === 0 ? text.replace(CONVERSATIONAL_LEAD, '').replace(ADVICE_LEAD, '').trim() : text))
      .map((text) => text.replace(/[.!;,\s]+$/, ''))
      .filter((text) => text.length > 0);
    if (parts.length === 0) continue;
    const whole = parts.join(' ');
    const kind: AdviceKind | undefined = SAFETY_NET_ADVICE.test(whole)
      ? 'safety-net'
      : ROUTING_ORDER.test(whole) || /^review\b/i.test(parts[0]!)
        ? 'follow-up'
        : ADVICE_PLEASE.test(parts[0]!)
          ? 'advice'
          : undefined;
    if (!kind) continue;
    const text = adviceInNoteVoice(kind, parts);
    if (text) found.push({ kind, text });
  }
  return found;
}

/** The clinician's advice sentences in note voice, one line; `undefined` when it still speaks (`I`, `me`, `we` …). */
function adviceInNoteVoice(kind: AdviceKind, parts: readonly string[]): string | undefined {
  const [first, ...rest] = parts.map(inAdviceVoice);
  const joined = [first!, ...rest.map((part) => part.replace(/^\p{Lu}(?!\p{Lu})/u, (letter) => letter.toLowerCase()))].join('; ');
  let text: string;
  if (ADVICE_PLEASE.test(joined)) text = `Advised to ${joined.replace(/^please\s+/i, '')}`;
  else if (ADVICE_IMPERATIVE.test(joined) && !/^review\b/i.test(joined)) text = `Advised to ${joined.replace(/^\p{Lu}/u, (l) => l.toLowerCase())}`;
  else if (kind === 'follow-up') text = capitalised(joined);
  else text = `Advised: ${joined.replace(/^\p{Lu}(?!\p{Lu})/u, (letter) => letter.toLowerCase())}`;
  return STILL_SPEAKING.test(text) ? undefined : `${text}.`;
}

function stemsOf(text: string): string[] {
  return contentTokens(withSpokenNumbersAsDigits(stripMarkdownEmphasis(text))).map((token) => (NUMBER_TOKEN.test(token) ? token : nearStem(token)));
}

function adviceAlreadyWritten(advice: StatedAdvice, held: ReadonlySet<string>, heldEmergency: boolean): boolean {
  if (advice.kind === 'safety-net' && heldEmergency && EMERGENCY_DESTINATION.test(advice.text)) return true;
  const stems = stemsOf(advice.text).filter((stem) => !ADVICE_FILLER.has(stem));
  if (stems.length === 0) return true;
  return stems.filter((stem) => held.has(stem)).length / stems.length >= ADVICE_HELD_SHARE;
}

/**
 * TASK-1079 r14 lane V (b) — e2e r14 (encounter 1): Risk Factors & Exposures read "Tobacco/alcohol use:
 * Not discussed." above "Tobacco/alcohol use: The patient stopped smoking five years ago. …". The first
 * turn wrote the template's labelled placeholder before the question was asked, and it stood beside the
 * answer once it came. A LABELLED placeholder line ("<label>: Not discussed", "<label>: Not stated") is
 * dropped from `text` whenever `text` or one of `others` (the section's other text) holds a real
 * statement for THAT label: a line under the same label, or an unlabelled sentence sharing a word with
 * the label. A placeholder for another label stays ("Systemic findings: Not discussed." beside the
 * vitals says the systemic exam was not done), and alone in its section it is the template's answer.
 */
interface LabelledLine {
  /** The label, lower-cased and whitespace-collapsed; `undefined` for an unlabelled sentence. */
  readonly label?: string;
  readonly placeholder: boolean;
  readonly real: boolean;
  readonly stems: ReadonlySet<string>;
}

function labelledLine(sentence: string): LabelledLine {
  const label = LINE_LABEL.exec(sentence);
  const rest = label ? sentence.slice(label[0].length) : sentence;
  const placeholder = isPlaceholderSentence(rest);
  return {
    ...(label
      ? {
          label: label[0]
            .replace(/^\s*(?:[-*•–—]+\s*)?/, '')
            .replace(/:\s*$/, '')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim(),
        }
      : {}),
    placeholder: label !== null && rest.trim().length > 0 && placeholder,
    real: rest.trim().length > 0 && !placeholder,
    stems: new Set(contentTokens(rest).map(nearStem)),
  };
}

/**
 * TASK-1092 lane W3C (F9, e2e r18) — and a placeholder one of the note's OTHER sections states for the same
 * label: "Current medications: None stated." in Medications & Allergies beside "Current medications:
 * Metformin … Atorvastatin …" in Treatment History. `elsewhere` is those other sections' text; only a
 * LABELLED real statement counts there (an unlabelled sentence of another section says nothing about this
 * label), and the labels must name the same thing: equal, or one the other's words plus more.
 */
function labelsNameTheSame(a: string, b: string): boolean {
  const left = new Set(contentTokens(a).map(nearStem));
  const right = new Set(contentTokens(b).map(nearStem));
  if (left.size === 0 || right.size === 0) return false;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  return [...small].every((stem) => large.has(stem));
}

function withoutSupersededLabelledPlaceholders(text: string, others: readonly string[], elsewhere: readonly string[] = []): string {
  const sentences = splitSentences(text);
  const lines = sentences.map((sentence) => labelledLine(sentence.text));
  if (!lines.some((line) => line.placeholder)) return text;
  const statements = [...lines, ...others.flatMap((other) => splitSentences(other).map((sentence) => labelledLine(sentence.text)))].filter(
    (line) => line.real,
  );
  const listedElsewhere = elsewhere
    .flatMap((other) => splitSentences(other).map((sentence) => labelledLine(sentence.text)))
    .filter((line) => line.real && line.label !== undefined);
  const superseded = (line: LabelledLine): boolean => {
    if (!line.placeholder || !line.label) return false;
    const labelStems = contentTokens(line.label).map(nearStem);
    return (
      statements.some((statement) =>
        statement.label !== undefined ? statement.label === line.label : labelStems.some((stem) => statement.stems.has(stem)),
      ) || listedElsewhere.some((statement) => labelsNameTheSame(statement.label!, line.label!))
    );
  };
  const kept = sentences.filter((_, index) => !superseded(lines[index]!));
  if (kept.length === sentences.length) return text;
  return kept
    .map((sentence) => `${sentence.text}${sentence.separator}`)
    .join('')
    .trim();
}

/**
 * TASK-1075 item 4 — the allergy section owns the allergies the transcript states
 * (`stated-allergies.ts`): one it does not name — in its stored text or in this turn's — is added to
 * this turn's contribution there.
 */
function withStatedAllergies(
  turn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  existing: ReadonlyMap<string, string>,
  transcript: string,
): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const home = allergySectionKey(compiled.sectionKeys, titles);
  if (!home) return turn;
  const section = turn[home] ?? {};
  const line = missingAllergyLine([existing.get(home) ?? '', section.addition ?? '', section.revision ?? ''].join('\n'), transcript);
  if (!line) return turn;
  const before = existing.get(home) ?? '';
  // TASK-1078 V-1 — a rewrite the fold will refuse (no contradiction, the section has content) would
  // take the line down with it; beside it, as an addition, the line still lands.
  const refusable = section.revision !== undefined && !section.contradiction && before.trim().length > 0 && !isNothingStatedPlaceholder(before);
  const contribution: TurnSection =
    section.revision !== undefined && !refusable
      ? { ...section, revision: `${section.revision.trim()} ${line}`.trim() }
      : { ...section, addition: section.addition?.trim() ? `${section.addition.trim()} ${line}` : line };
  return { ...turn, [home]: contribution };
}

// =================================================================================================
// TASK-1077 item 3 — what the clinic record says is labelled as the clinic record
// =================================================================================================

/** A sentence that already names where it came from (the final note's and the model's own labels). */
const ALREADY_SOURCED =
  /\b(?:clinic record|earlier record|previous record|prior record|from (?:the )?[^.]{0,40}\bnote|record,? \d{4}|encounter \d+)\b/i;
/** A short label a clinical line opens with ("Allergy: ", "Medications: ") — not measured, kept in the text. */
const LINE_LABEL = /^\s*(?:[-*•–—]+\s*)?[\p{L}][\p{L}\s&/]{0,30}:\s+/u;
/** A heading line of `formatPreviousVisitsForPrompt`: `<date> · <department> · …`, or a date alone. */
const VISIT_HEADING_DATE = /^\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\s*$/;

interface ClinicVisit {
  readonly date?: string;
  readonly source: GroundingSource;
}

/** The PREVIOUS CASE NOTES SUMMARY block split into its visits, each with the date its heading gives. */
function clinicVisits(previousVisits: string): ClinicVisit[] {
  const visits: ClinicVisit[] = [];
  let date: string | undefined;
  for (const chunk of previousVisits.split(/\n\s*\n/)) {
    const [first = '', ...rest] = chunk.split('\n');
    let body = chunk;
    const headingDate = first.includes(' · ') ? first.split(' · ')[0]!.trim() : VISIT_HEADING_DATE.exec(first)?.[1];
    if (headingDate !== undefined) {
      date = /\d/.test(headingDate) ? headingDate : undefined;
      body = rest.join('\n');
    }
    if (body.trim().length > 0) visits.push({ ...(date ? { date } : {}), source: groundingSource(body) });
  }
  return visits;
}

/**
 * TASK-1079 r13 lane V (a) — the lead a model writes the clinic's history under ("Prior history includes
 * …", "Past history of …"). Taken off before the sentence is measured against the record (its words are
 * the model's, not the record's), and off the labelled text (the label says it).
 */
const HISTORY_LEAD =
  /^(?:(?:the )?patient(?:'s)? )?(?:has (?:a )?)?(?:(?:(?:prior|past|previous)\s+(?:medical\s+)?)?history)\s+(?:includes?|including|of|shows?|is significant for|significant for|notable for|reveals?)\s+/i;
/** TASK-1079 r13 lane V (f) — "Advised MRI Brain (from prior record)." — the model's own provenance mark. */
const PROVENANCE_SUFFIX = /\s*\((?:from |per |in )?(?:the )?(?:prior|previous|earlier|clinic|old) (?:records?|notes?|visits?)\)/i;
/** "known hypertension on amlodipine 5 mg" — the record's medicine, written as today's. */
const ON_DOSED_DRUG =
  /(?<!\b(?:was|were|is|are|been|be|currently|presently|remains|remained|kept|started|continued))\s+on\s+(?=[\p{L}][\p{L}-]*\s+\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|ml|iu|units?)\b)/giu;

/** The reference rule of `supportedBy`, against a bare token set: coverage, and every number present. */
function tokensSupportedBy(tokens: readonly string[], set: ReadonlySet<string>): boolean {
  if (tokens.length === 0 || tokens.some((token) => NUMBER_TOKEN.test(token) && !set.has(token))) return false;
  return tokens.filter((token) => set.has(token)).length / tokens.length >= GROUNDING_REFERENCE_COVERAGE;
}

/**
 * e2e r6 (L1, L3) — the live note wrote the clinic's medicine list and allergy as today's ("Current
 * medications include T. NEBICARD …" in Treatment History, "Allergy: Allergic to allopurinol." under
 * Medications & Allergies and under Family History). A sentence the PREVIOUS CASE NOTES SUMMARY supports
 * and today's transcript does not — both by the grounding guard's own measure — is prefixed
 * `From the clinic record (<visit date>):`, in whichever section it landed (the template's sections are
 * not moved or renamed). A sentence that already names its source, or carries a written date, is left
 * alone. "Current" is taken off a "Current medications …" lead: the record's list is not today's.
 */
function withClinicRecordLabels(turn: ParsedTurn, grounding: TurnGrounding, compiled?: CompiledDocumentTemplate): ParsedTurn {
  const previousVisits = grounding.previousVisits?.trim() ?? '';
  if (!previousVisits) return turn;
  const titles = new Map(compiled?.checklist.map((entry) => [entry.key, entry.title]) ?? []);
  const visits = clinicVisits(previousVisits);
  const transcript = new Set(contentTokens(grounding.transcript));
  const union = new Set(visits.flatMap((visit) => [...visit.source.tokens]));
  /**
   * The dates of the visits the measured text is the record of: the visit that supports it, and —
   * TASK-1079 r13 lane V (a), "Prior history includes occasional dizziness [2026-03-03] and known
   * hypertension on amlodipine [2025-11-14]" — every other visit that contributes a distinctive word it
   * lacks; or, when no single visit supports it, every visit contributing a distinctive word to a
   * sentence the visits support TOGETHER. `undefined` when the record does not support it.
   */
  const recordDates = (measured: string, tokens: readonly string[]): string[] | undefined => {
    const visit = visits.find((candidate) => supportedBy(measured, tokens, candidate.source));
    if (!visit && !tokensSupportedBy(tokens, union)) return undefined;
    const distinctive = (token: string) => !NUMBER_TOKEN.test(token) && !GROUNDING_GENERIC.has(token);
    return visits
      .filter(
        (candidate) =>
          candidate === visit || tokens.some((token) => distinctive(token) && candidate.source.tokens.has(token) && !visit?.source.tokens.has(token)),
      )
      .flatMap((candidate) => (candidate.date ? [candidate.date] : []));
  };
  /**
   * The sentence with its label, and the label it carries (`undefined` when it carries none). TASK-1078
   * item 2: `bare` writes the record's text WITHOUT the label — the run it continues already has it.
   */
  const labelled = (sentence: string, bare = false): { readonly text: string; readonly label?: string } => {
    // TASK-1079 r13 lane V (f) — "(from prior record)" says WHERE it came from; the label says it the house way.
    const sourced = PROVENANCE_SUFFIX.test(sentence);
    const plain = sourced ? sentence.replace(PROVENANCE_SUFFIX, '') : sentence;
    if (!isEligibleSentence(plain) || (!sourced && ALREADY_SOURCED.test(plain)) || CLINIC_RECORD_LABEL_LEAD.test(plain)) return { text: sentence };
    if ((plain.match(GROUNDING_DATE) ?? []).length > 0) return { text: sentence };
    const measured = plain.replace(LINE_LABEL, '').replace(HISTORY_LEAD, '');
    const tokens = contentTokens(measured);
    if (tokens.length < 2 || (!sourced && tokensSupportedBy(tokens, transcript))) return { text: sentence };
    const dates = recordDates(measured, tokens);
    if (!dates && !sourced) return { text: sentence };
    const marker = LIST_MARKER.exec(plain)?.[0] ?? '';
    const body = capitalised(
      plain
        .slice(marker.length)
        .replace(HISTORY_LEAD, '')
        .replace(/^current\s+(?=(?:medications?|medicines?|drugs?|treatments?)\b)/i, '')
        // TASK-1078 item 2 (e2e r7) — "The patient is currently on Nebicard …": the record's list, not today's.
        .replace(/^(?:(?:the )?patient (?:is|was) )?(?:currently |presently )?(?:on|taking)\s+(?=\S)/i, (lead) =>
          /\b(?:currently|presently|patient)\b/i.test(lead) ? 'Medications: ' : lead,
        )
        // TASK-1079 item 1 — "… and is currently on Nebicard": the record's list is not today's.
        .replace(/\b(?:(?:is|are) )?(?:currently|presently) (on|taking)\b/gi, (_all, verb: string) => `was ${verb.toLowerCase()}`)
        .replace(/\b(?:currently|presently)\s+/gi, '')
        // TASK-1079 r13 lane V (a) — "known hypertension on amlodipine 5 mg": nor is a bare "on <dosed drug>".
        .replace(ON_DOSED_DRUG, ', was on '),
    );
    const label = `${CLINIC_RECORD_LABEL}${dates && dates.length > 0 ? ` (${dates.join(', ')})` : ''}`;
    return { text: bare ? `${marker.trimStart()}${body}` : `${marker.trimStart()}${label}: ${body}`, label };
  };
  let changed = false;
  const next: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    const kept: MutableTurnSection = { ...section };
    // An examination section is the exam-readings guard's (TASK-1075 item 1): its rules decide there.
    if (compiled && isExamSection(key, titles.get(key) ?? key)) {
      next[key] = kept;
      continue;
    }
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      // TASK-1078 item 2 (e2e r7 L1) — "From the clinic record (2025-07-08):" stood before every sentence
      // of one histology paragraph (~10 times). A sentence that continues, on the same line, a run already
      // labelled from the same visit carries no label of its own.
      let runLabel: string | undefined;
      const rewritten = sentences.map((sentence, index) => {
        const continues = index > 0 && runLabel !== undefined && !/\n/.test(sentences[index - 1]!.separator);
        const first = labelled(sentence.text);
        const result = continues && first.label === runLabel ? labelled(sentence.text, true) : first;
        // A line too short to judge ("Tumor focality: Unifocal.") neither starts nor ends the run.
        const judged = contentTokens(sentence.text.replace(LINE_LABEL, '')).length >= 2;
        if (first.label !== undefined || judged || /\n/.test(sentence.separator)) runLabel = first.label;
        return result.text;
      });
      if (rewritten.every((text, index) => text === sentences[index]!.text)) continue;
      changed = true;
      kept[field] = rewritten
        .map((text, index) => `${text}${sentences[index]!.separator}`)
        .join('')
        .trim();
    }
    next[key] = kept;
  }
  return changed ? next : turn;
}

// =================================================================================================
// TASK-1079 r13 lane V (c, f) — the clinic's history stands in the history section
// =================================================================================================

/**
 * e2e r13 (encounter 1): the labelled clinic history written again under Plan of Care ("Prior history
 * includes occasional dizziness and known hypertension on amlodipine …"), and the clinic's MRI under
 * Investigations ("Imaging: Advised MRI Brain (from prior record).") — the record in today's plan and
 * today's results. A sentence that IS the clinic record (it carries the `Earlier record` label, a
 * provenance mark, or a "Prior history includes …" lead) is taken out of the CURRENT plan and the
 * current results sections and written under the template's history section — its past-history
 * section, else its review-of-the-previous-visit section; the fold's dedup then drops it there when that
 * section already holds it. A template with neither keeps it where it was written: nothing is lost.
 * A results section that COMPARES previous with current results is left alone (that is its job).
 */
const PAST_HISTORY_SECTION = /\bpast\b.*\bhistory\b|\bmedical history\b/;
const PREVIOUS_VISIT_SECTION = /\b(?:previous|prior|last)\b/;
const COMPARED_OR_PRIOR_SECTION = /\b(?:compar\w*|previous|prior|past|last|history)\b/;

function isClinicRecordSentence(sentence: string): boolean {
  const text = sentence.replace(LIST_MARKER, '');
  return CLINIC_RECORD_LABEL_LEAD.test(text) || HISTORY_LEAD.test(text) || PROVENANCE_SUFFIX.test(text);
}

/** The template's section for the clinic's history: its past-history section, else its review-of-the-previous-visit section. */
function clinicRecordHome(compiled: CompiledDocumentTemplate): string | undefined {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const words = (key: string) => sectionWords(key, titles.get(key) ?? key);
  return (
    compiled.sectionKeys.find((key) => PAST_HISTORY_SECTION.test(words(key)) && !FAMILY_SECTION_WORDS.test(words(key))) ??
    compiled.sectionKeys.find((key) => PREVIOUS_VISIT_SECTION.test(words(key)) && !isExamSection(key, titles.get(key) ?? key))
  );
}

function withClinicRecordsInHistory(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const words = (key: string) => sectionWords(key, titles.get(key) ?? key);
  const exam = (key: string) => isExamSection(key, titles.get(key) ?? key);
  const home = clinicRecordHome(compiled);
  if (!home) return turn;
  const isSource = (key: string) =>
    key !== home &&
    !exam(key) &&
    (isCurrentPlanSection(key, titles.get(key) ?? key) || (RESULTS_SECTION.test(words(key)) && !COMPARED_OR_PRIOR_SECTION.test(words(key))));

  const moved: string[] = [];
  const next: Record<string, TurnSection> = { ...turn };
  for (const [key, section] of Object.entries(turn)) {
    if (!isSource(key)) continue;
    const kept: MutableTurnSection = { ...section };
    let touched = false;
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      const survivors = sentences.filter((sentence) => {
        if (!isEligibleSentence(sentence.text) || !isClinicRecordSentence(sentence.text)) return true;
        moved.push(sentence.text.replace(LIST_MARKER, '').trim());
        return false;
      });
      if (survivors.length === sentences.length) continue;
      touched = true;
      const text = survivors
        .map((sentence) => `${sentence.text}${sentence.separator}`)
        .join('')
        .trim();
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    if (!touched) continue;
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
    else delete next[key];
  }
  if (moved.length === 0) return turn;
  const section = next[home] ?? {};
  const line = moved.join(' ');
  const before = existing.get(home) ?? '';
  // As `withStatedAllergies`: beside a rewrite the fold will refuse, the moved text lands as an addition.
  const refusable = section.revision !== undefined && !section.contradiction && before.trim().length > 0 && !isNothingStatedPlaceholder(before);
  next[home] =
    section.revision !== undefined && !refusable
      ? { ...section, revision: `${section.revision.trim()} ${line}`.trim() }
      : { ...section, addition: section.addition?.trim() ? `${section.addition.trim()} ${line}` : line };
  return next;
}

// =================================================================================================
// TASK-1079 r15 lane V (b) — the clinic record stands once, in its home section
// =================================================================================================

/**
 * e2e r15 (encounter 1): the labelled clinic record ("Earlier record (2026-06-20): … metformin 500 mg BD.
 * HbA1c 7.8 %. … Atorvastatin 10 mg HS started. …") stood in Past Medical & Surgical History, and again —
 * in parts — in History of Illness, Treatment History and Medications & Allergies, one turn after another.
 * The cross-section rule only FLAGS a repeat. A clinic-record RUN (a sentence carrying the record label,
 * and the sentences continuing it on the same line) written outside the record's home section
 * ({@link clinicRecordHome}) loses every sentence the home already carries — stored, or written there this
 * turn — by the grounding guard's own measure ({@link tokensSupportedBy}: every number, most words). What
 * the home does not carry stays, under the run's label. A section that COMPARES previous with current
 * (that is its job) and an examination section are left alone; a template with no home keeps everything.
 */
const COMPARED_SECTION = /\bcompar\w*/;

function withClinicRecordOnceInHome(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const home = clinicRecordHome(compiled);
  if (!home) return turn;
  const held = new Set(contentTokens([existing.get(home) ?? '', turn[home]?.addition ?? '', turn[home]?.revision ?? ''].join('\n')));
  if (held.size === 0) return turn;
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  let changed = false;
  const next: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    const title = titles.get(key) ?? key;
    if (key === home || isExamSection(key, title) || COMPARED_SECTION.test(sectionWords(key, title))) {
      next[key] = section;
      continue;
    }
    const kept: MutableTurnSection = { ...section };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      let label: string | undefined;
      let pendingLabel: string | undefined;
      let touched = false;
      const out: string[] = [];
      sentences.forEach((sentence, index) => {
        const text = sentence.text.replace(LIST_MARKER, '');
        const lead = CLINIC_RECORD_LABEL_LEAD.exec(text);
        const continues = !lead && label !== undefined && index > 0 && !/\n/.test(sentences[index - 1]!.separator);
        if (lead) label = lead[0];
        else if (!continues) label = undefined;
        if (label === undefined) {
          out.push(`${sentence.text}${sentence.separator}`);
          return;
        }
        const body = lead ? text.slice(lead[0].length) : text;
        const tokens = contentTokens(body);
        if (tokens.length > 0 && tokensSupportedBy(tokens, held)) {
          touched = true;
          // The label goes with its sentence; the next survivor of the run carries it.
          if (lead) pendingLabel = lead[0];
          return;
        }
        if (!lead && pendingLabel) {
          out.push(`${pendingLabel}${capitalised(body)}${sentence.separator}`);
        } else out.push(`${sentence.text}${sentence.separator}`);
        pendingLabel = undefined;
      });
      if (!touched) continue;
      changed = true;
      const text = out.join('').trim();
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
    else changed = true;
  }
  return changed ? next : turn;
}

// =================================================================================================
// TASK-1079 r13 lane V (e) — a live sentence stands in its best section only
// =================================================================================================

/**
 * e2e r13 (encounter 2): "The tightness is a bit better today" in Review of Previous Plan, Presenting
 * Complaints AND New Findings, and the plan ("Sugars are high, increasing Metformin to one thousand
 * milligrams twice daily. Starting amlodipine 5mg …") in Presenting Complaints as well as in the plan.
 * The cross-section rule (TASK-1001) only FLAGS a repeat, and the near-repeat dedup works within one
 * section. Two narrow rules, each with a home the sentence demonstrably belongs to:
 *
 * 1. PLAN → plan. A sentence in a complaints section that CHANGES a medicine (a dose — digits or spoken
 *    words — with a start / increase / reduce / stop / switch / prescribe verb) is a plan item. It is not
 *    written there: when the current plan section holds (stored, or this turn) a sentence that carries
 *    its numbers and most of its words, including a word other than the dose/verb vocabulary (the drug),
 *    it is dropped; otherwise it moves to the plan. A medicine the patient reports taking (no change
 *    verb) stays.
 * 2. COMPLAINT → complaints. A sentence that a complaints section holds (stored, or this turn) is not
 *    written into a NARRATIVE section beside it (`COMPLAINT_REPEAT_SECTION`: a review, new findings,
 *    history of illness) when it says nothing the complaint does not (`isNearRepeat`, the dedup's own
 *    measure — a changed word is new text). Plan, orders, follow-up, examination, results, medication
 *    and demographics sections are never touched: they legitimately restate.
 *
 * A template with no complaints section is untouched. Everything kept keeps its original text and order.
 */
const PLAN_CHANGE_VERB =
  /\b(?:start(?:s|ed|ing)?|increas(?:e|es|ed|ing)|reduc(?:e|es|ed|ing)|decreas(?:e|es|ed|ing)|stop(?:s|ped|ping)?|switch(?:es|ed|ing)?|prescrib(?:e|es|ed|ing)|initiat(?:e|es|ed|ing)|add(?:s|ed|ing)?|titrat(?:e|es|ed|ing)|commenc(?:e|es|ed|ing))\b/i;
const SPOKEN_DOSE =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|fifty|hundred|thousand|half)\s+(?:milligrams?|micrograms?|grams?|units?|tablets?|mg|mcg)\b/i;
/** Words a plan restatement shares with any other plan line — never enough, alone, to call two plans one. */
const PLAN_COMMON_STEMS: ReadonlySet<string> = new Set(
  [
    ...GROUNDING_GENERIC,
    'increase',
    'increased',
    'reduce',
    'decrease',
    'stop',
    'switch',
    'prescribe',
    'initiate',
    'add',
    'blood',
    'pressure',
    'sugars',
    'high',
    'thousand',
    'hundred',
  ].map(nearStem),
);
const PLAN_COVERAGE = 0.6;

function isPlanChange(sentence: string): boolean {
  return (ROUTING_DOSE.test(sentence) || SPOKEN_DOSE.test(sentence)) && PLAN_CHANGE_VERB.test(sentence);
}

interface PlanForm {
  readonly stems: ReadonlySet<string>;
  readonly numbers: ReadonlySet<string>;
}

/**
 * TASK-1092 gfix — "one thousand milligrams" is the dose "1000 mg": the stated order lane N2 restates
 * from the transcript keeps the doctor's words, and a moved sentence with the dose in digits read as a
 * different dose ("1" + "thousand"), so the order was written into the plan twice.
 */
function withSpokenMagnitudes(text: string): string {
  return text.replace(/\b(\d+)\s+(hundred|thousand)\b/gi, (_, value: string, magnitude: string) =>
    String(Number(value) * (magnitude.toLowerCase() === 'thousand' ? 1000 : 100)),
  );
}

function planForm(sentence: string): PlanForm {
  const content = contentTokens(withSpokenMagnitudes(withSpokenNumbersAsDigits(stripMarkdownEmphasis(sentence))));
  return {
    stems: new Set(content.filter((token) => !NUMBER_TOKEN.test(token)).map(nearStem)),
    numbers: new Set(content.filter((token) => NUMBER_TOKEN.test(token))),
  };
}

function planCovers(held: PlanForm, candidate: PlanForm): boolean {
  if (candidate.stems.size === 0 || ![...candidate.numbers].every((number) => held.numbers.has(number))) return false;
  const shared = [...candidate.stems].filter((stem) => held.stems.has(stem));
  return shared.length / candidate.stems.size >= PLAN_COVERAGE && shared.some((stem) => !PLAN_COMMON_STEMS.has(stem));
}

/**
 * The NARRATIVE sections rule 2 may take a complaint repeat out of — a review of the previous visit, new
 * findings / complications, the history of the illness. Named, not inferred: a catch-all ("Additional
 * Data") and every other section keep the TASK-1001 owner decision (a repeat is FLAGGED, never dropped).
 */
const COMPLAINT_REPEAT_SECTION = /\b(?:review|previous|prior|last|findings?|complications?|illness|hpi|course|interval)\b/;
const NOT_NARRATIVE_SECTION =
  /\b(?:exam\w*|vitals?|investigations?|results?|labs?|laboratory|diagnostics?|tests?|medications?|medicines?|drugs?|allerg\w*|demographics?|identifiers?|identification|particulars)\b/;

function withSentencesInBestSection(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const words = (key: string) => sectionWords(key, titles.get(key) ?? key);
  const complaints = compiled.sectionKeys.filter((key) => COMPLAINTS_SECTION.test(words(key)));
  if (complaints.length === 0) return turn;
  const plan = compiled.sectionKeys.find((key) => isCurrentPlanSection(key, titles.get(key) ?? key));
  // Only text this turn writes is moved: an addition, or a revision that is a FIRST write.
  const fieldOf = (key: string, section: TurnSection): 'addition' | 'revision' | undefined => {
    if (section.revision !== undefined) {
      const before = existing.get(key) ?? '';
      return section.contradiction || (before.trim().length > 0 && !isNothingStatedPlaceholder(before)) ? undefined : 'revision';
    }
    return section.addition !== undefined ? 'addition' : undefined;
  };
  const sentencesOf = (text: string) => splitSentences(text).filter((sentence) => isEligibleSentence(sentence.text));
  const rejoin = (sentences: readonly Sentence[]) =>
    sentences
      .map((sentence) => `${sentence.text}${sentence.separator}`)
      .join('')
      .trim();

  const next: Record<string, TurnSection> = { ...turn };
  let changed = false;
  const write = (key: string, field: 'addition' | 'revision', text: string) => {
    changed = true;
    const kept: MutableTurnSection = { ...next[key] };
    if (text.length > 0) kept[field] = text;
    else delete kept[field];
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
    else delete next[key];
  };

  // 1. PLAN → plan.
  if (plan) {
    const held = [existing.get(plan) ?? '', turn[plan]?.addition ?? '', turn[plan]?.revision ?? ''].flatMap((text) =>
      sentencesOf(text).map((sentence) => planForm(sentence.text)),
    );
    const movedToPlan: string[] = [];
    for (const key of complaints) {
      const section = next[key];
      const field = section && fieldOf(key, section);
      if (!section || !field || key === plan) continue;
      const sentences = splitSentences(section[field] ?? '');
      const kept = sentences.filter((sentence) => {
        if (!isEligibleSentence(sentence.text) || !isPlanChange(sentence.text)) return true;
        const form = planForm(sentence.text);
        if (!held.some((candidate) => planCovers(candidate, form))) {
          movedToPlan.push(sentence.text.replace(LIST_MARKER, '').trim());
          held.push(form);
        }
        return false;
      });
      if (kept.length !== sentences.length) write(key, field, rejoin(kept));
    }
    if (movedToPlan.length > 0) {
      const section = next[plan] ?? {};
      const line = movedToPlan.join(' ');
      next[plan] = section.addition?.trim() ? { ...section, addition: `${section.addition.trim()} ${line}` } : { ...section, addition: line };
      changed = true;
    }
  }

  // 2. COMPLAINT → complaints.
  const complaintTexts = complaints.flatMap((key) => [existing.get(key) ?? '', next[key]?.addition ?? '', next[key]?.revision ?? '']);
  const heldComplaints = complaintTexts
    .flatMap((text) => sentencesOf(text))
    .filter(
      (sentence) =>
        !isPlanChange(sentence.text) &&
        !routableContentKind(sentence.text) &&
        !isResultStatement(sentence.text) &&
        !VITAL_READING.test(sentence.text),
    );
  if (heldComplaints.length > 0) {
    const heldKeys = new Set(heldComplaints.map((sentence) => normaliseForComparison(sentence.text)));
    const heldMatch = heldComplaints.map((sentence) => matchForm(sentence.text));
    const heldNear = heldComplaints.map((sentence) => nearForm(sentence.text));
    for (const key of compiled.sectionKeys) {
      const section = next[key];
      const field = section && fieldOf(key, section);
      if (!section || !field || complaints.includes(key) || key === plan) continue;
      if (!COMPLAINT_REPEAT_SECTION.test(words(key)) || NOT_NARRATIVE_SECTION.test(words(key))) continue;
      if (routableSectionKind(key, titles.get(key) ?? key) || isExamSection(key, titles.get(key) ?? key)) continue;
      const sentences = splitSentences(section[field] ?? '');
      const kept = sentences.filter((sentence) => {
        if (!isEligibleSentence(sentence.text)) return true;
        const form = matchForm(sentence.text);
        const repeat =
          heldKeys.has(normaliseForComparison(sentence.text)) ||
          heldMatch.some((candidate) => sentencesMatch(form, candidate)) ||
          // TASK-1092 lane N2 (F9 d) — "feeling a bit tired" repeats "being a bit tired".
          isNearRepeat(nearForm(sentence.text), heldNear, REPORTING_VERB_FILLER);
        return !repeat;
      });
      if (kept.length !== sentences.length) write(key, field, rejoin(kept));
    }
  }
  return changed ? next : turn;
}

// =================================================================================================
// TASK-1079 r14 lane V (a) — a companion's report about the PATIENT is not a relative's history
// =================================================================================================

/**
 * e2e r14 (encounter 1): the patient said "My mother had diabetes", then his wife, on the patient's mic,
 * said "Doctor, he also gets breathless at night sometimes", and Family History read "Mother had
 * diabetes and sometimes gets breathless at night". A family-history sentence carries only what the
 * transcript attributes to a relative.
 *
 * Each clause of a Family History sentence (split at `;`, `and`, `but`) that names no relative is found
 * in the transcript (the window that shares most of its content words) and the transcript's nearest
 * referent before it decides whose it is: `I` / `me` / `my husband` / `the patient`, or `he` / `him`
 * when no male relative was named just before (a `he` after "my mother" is the patient), make it the
 * PATIENT's. `she`, `they` or a relative word make it not the patient's. Only a clause EVERY matching
 * window gives to the patient leaves; it moves to the history of illness (the complaints section when
 * there is none), phrased "The patient …", unless that section (stored or this turn) already says it.
 * The relative's own clauses stay, rejoined with "and". Without the transcript nothing moves.
 */
const FAMILY_SECTION = /\bfamily\b/;
const RELATIVE_WORDS: ReadonlySet<string> = new Set(
  (
    'mother mom mum mummy father dad daddy brother brothers sister sisters parent parents grandmother grandfather grandma ' +
    'grandpa grandparents uncle uncles aunt aunts aunty auntie son sons daughter daughters cousin cousins sibling siblings ' +
    'family relative relatives maternal paternal'
  ).split(' '),
);
const MALE_RELATIVE_WORDS: ReadonlySet<string> = new Set(['father', 'dad', 'daddy', 'brother', 'son', 'uncle', 'grandfather', 'grandpa']);
const PATIENT_REFERENTS: ReadonlySet<string> = new Set(['i', 'me', 'myself', 'husband', 'patient']);
const MALE_PRONOUNS: ReadonlySet<string> = new Set(['he', 'him', 'himself']);
const OTHER_REFERENTS: ReadonlySet<string> = new Set(['she', 'her', 'herself', 'they', 'them', 'wife']);
/** How far back from a mention the referent is looked for, and how wide a matching window is. */
const REFERENT_LOOKBACK = 10;
const CLAUSE_WINDOW = 12;
/** Share of a clause's content stems a window must carry to be "the same mention". */
const CLAUSE_MATCH = 0.6;
/** Share of a clause's content stems the destination section must carry to already say it. */
const CLAUSE_HELD = 0.75;
const CLAUSE_SPLIT = /\s*;\s*|,?\s+(?:and|but)\s+/i;

type Referent = 'patient' | 'other';

function lowerTokens(text: string): string[] {
  return text.toLowerCase().match(MATCH_TOKEN) ?? [];
}

/** The transcript's referent for the mention at `at`: the nearest referent word before it. */
function referentBefore(tokens: readonly string[], at: number): Referent {
  for (let index = at; index >= Math.max(0, at - REFERENT_LOOKBACK); index -= 1) {
    const token = tokens[index]!;
    if (RELATIVE_WORDS.has(token) || OTHER_REFERENTS.has(token)) return 'other';
    if (PATIENT_REFERENTS.has(token)) return 'patient';
    if (MALE_PRONOUNS.has(token)) {
      // "My father had a heart attack, he was …" — `he` is the father.
      for (let back = index - 1; back >= Math.max(0, index - REFERENT_LOOKBACK); back -= 1) {
        if (MALE_RELATIVE_WORDS.has(tokens[back]!)) return 'other';
      }
      return 'patient';
    }
  }
  return 'other';
}

/** Whether EVERY transcript window that carries `clause` gives it to the patient. */
function clauseIsThePatients(clause: string, transcriptTokens: readonly string[], transcriptStems: readonly string[]): boolean {
  if (lowerTokens(clause).some((token) => RELATIVE_WORDS.has(token))) return false;
  const stems = [...new Set(contentTokens(clause).map(nearStem))];
  if (stems.length === 0) return false;
  const wanted = new Set(stems);
  let best = 0;
  let anchors: number[] = [];
  for (let start = 0; start < transcriptStems.length; start += 1) {
    if (!wanted.has(transcriptStems[start]!)) continue;
    const seen = new Set(transcriptStems.slice(start, start + CLAUSE_WINDOW).filter((stem) => wanted.has(stem)));
    if (seen.size > best) {
      best = seen.size;
      anchors = [start];
    } else if (seen.size === best) anchors.push(start);
  }
  if (best === 0 || best / stems.length < CLAUSE_MATCH) return false;
  return anchors.every((at) => referentBefore(transcriptTokens, at) === 'patient');
}

/** "sometimes gets breathless at night" / "He sometimes …" → "The patient sometimes …". */
function asPatientSentence(clause: string): string {
  const body = clause.trim().replace(/[.!;:,]+$/, '');
  const subjectless = /^(?:he|him)\b\s*/i.test(body) ? body.replace(/^(?:he|him)\b\s*/i, '') : body;
  const phrased = /^\p{Ll}/u.test(subjectless) || subjectless !== body ? `The patient ${subjectless}` : subjectless;
  return `${capitalised(phrased)}.`;
}

function withPatientSymptomsOutOfFamilyHistory(
  turn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  existing: ReadonlyMap<string, string>,
  transcript: string,
): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const words = (key: string) => sectionWords(key, titles.get(key) ?? key);
  const family = compiled.sectionKeys.filter((key) => FAMILY_SECTION.test(words(key)) && turn[key] !== undefined);
  if (family.length === 0) return turn;
  const destination =
    compiled.sectionKeys.find((key) => homeKindOf(key, titles.get(key) ?? key) === 'hpi') ??
    compiled.sectionKeys.find((key) => COMPLAINTS_SECTION.test(words(key)));
  if (!destination) return turn;
  const transcriptTokens = lowerTokens(transcript);
  const transcriptStems = transcriptTokens.map((token) => (token.length >= 3 && !GROUNDING_STOPWORDS.has(token) ? nearStem(token) : ''));
  const heldStems = new Set(
    [existing.get(destination) ?? '', turn[destination]?.addition ?? '', turn[destination]?.revision ?? ''].flatMap((text) =>
      contentTokens(text).map(nearStem),
    ),
  );

  const next: Record<string, TurnSection> = { ...turn };
  const moved: string[] = [];
  let changed = false;
  for (const key of family) {
    const section: MutableTurnSection = { ...next[key] };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      let fieldChanged = false;
      const kept = splitSentences(value).flatMap((sentence) => {
        const terminal = /[.!?…]+$/.exec(sentence.text)?.[0] ?? '.';
        const clauses = sentence.text.replace(/[.!?…]+$/, '').split(CLAUSE_SPLIT);
        const patients = clauses.map((clause) => clauseIsThePatients(clause, transcriptTokens, transcriptStems));
        if (!patients.some(Boolean)) return [`${sentence.text}${sentence.separator}`];
        fieldChanged = true;
        clauses.forEach((clause, index) => {
          if (!patients[index]) return;
          const stems = [...new Set(contentTokens(clause).map(nearStem))];
          const held = stems.filter((stem) => heldStems.has(stem)).length / stems.length >= CLAUSE_HELD;
          if (!held) {
            moved.push(asPatientSentence(clause));
            stems.forEach((stem) => heldStems.add(stem));
          }
        });
        const relatives = clauses.filter((_, index) => !patients[index]);
        return relatives.length > 0 ? [`${relatives.join(' and ')}${terminal}${sentence.separator}`] : [];
      });
      if (!fieldChanged) continue;
      changed = true;
      const text = kept.join('').trim();
      if (text.length > 0) section[field] = text;
      else delete section[field];
    }
    if (section.addition !== undefined || section.revision !== undefined) next[key] = section;
    else delete next[key];
  }
  if (!changed) return turn;
  if (moved.length > 0) {
    const target = next[destination] ?? {};
    const line = moved.join(' ');
    next[destination] = target.addition?.trim() ? { ...target, addition: `${target.addition.trim()} ${line}` } : { ...target, addition: line };
  }
  return next;
}

// =================================================================================================
// TASK-1079 r14 lane V (d) — safety-net / return advice belongs to the plan
// =================================================================================================

/**
 * e2e r14 (encounter 1): Medications & Allergies read "It is safe with Metformin and Atorvastatin. Take
 * it after breakfast. Very important if the chest pain comes at rest." — the doctor's emergency-
 * department safety net, under the medicines. Safety-net and return advice (go to the emergency
 * department, come back / return if …, "very important if …", "if the pain comes at rest / gets worse")
 * written in a medication, allergy, examination, investigation or diagnosis section moves to the
 * follow-up section (the current plan section when there is none) — or is dropped there when that
 * section (stored or this turn) already carries it. Narrative history sections are never touched: "the
 * pain comes at rest" there is a symptom.
 */
const SAFETY_NET_ADVICE =
  /\b(?:emergency (?:department|room|services)|casualty|go straight to|call (?:an )?ambulance|seek (?:urgent|immediate|emergency)|return (?:immediately|at once|sooner|earlier|if)|come (?:back )?(?:earlier|sooner|immediately|straight away)|very important if|if (?:it|the [\p{L} ]{1,30}?|symptoms?|pain) (?:comes? (?:on )?at rest|comes? back|gets? worse|worsens|persists|recurs|lasts? (?:more|longer)))/iu;
const SAFETY_NET_SOURCE_SECTION =
  /\b(?:medications?|medicines?|drugs?|allerg\w*|exam\w*|vitals?|investigations?|results?|labs?|laboratory|diagnos\w*|impression|assessment)\b/;

function withSafetyNetInPlan(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const target =
    compiled.sectionKeys.find((key) => routableSectionKind(key, titles.get(key) ?? key) === 'follow-up') ??
    compiled.sectionKeys.find((key) => isCurrentPlanSection(key, titles.get(key) ?? key));
  if (!target) return turn;
  const sources = compiled.sectionKeys.filter((key) => {
    if (key === target || turn[key] === undefined) return false;
    const title = titles.get(key) ?? key;
    return SAFETY_NET_SOURCE_SECTION.test(sectionWords(key, title)) && !routableSectionKind(key, title);
  });
  if (sources.length === 0) return turn;
  const held = [existing.get(target) ?? '', turn[target]?.addition ?? '', turn[target]?.revision ?? ''].flatMap((text) =>
    splitSentences(text).filter((sentence) => isEligibleSentence(sentence.text)),
  );
  const heldKeys = new Set(held.map((sentence) => normaliseForComparison(sentence.text)));
  const heldNear = held.map((sentence) => nearForm(sentence.text));

  const next: Record<string, TurnSection> = { ...turn };
  const moved: string[] = [];
  let changed = false;
  for (const key of sources) {
    const section: MutableTurnSection = { ...next[key] };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      const kept = sentences.filter((sentence) => {
        if (!isEligibleSentence(sentence.text) || !SAFETY_NET_ADVICE.test(sentence.text)) return true;
        const text = sentence.text.replace(LIST_MARKER, '').trim();
        const near = nearForm(text);
        if (!heldKeys.has(normaliseForComparison(text)) && !isNearRepeat(near, heldNear)) {
          moved.push(text);
          heldKeys.add(normaliseForComparison(text));
          heldNear.push(near);
        }
        return false;
      });
      if (kept.length === sentences.length) continue;
      changed = true;
      const text = kept
        .map((sentence) => `${sentence.text}${sentence.separator}`)
        .join('')
        .trim();
      if (text.length > 0) section[field] = text;
      else delete section[field];
    }
    if (section.addition !== undefined || section.revision !== undefined) next[key] = section;
    else delete next[key];
  }
  if (!changed) return turn;
  if (moved.length > 0) {
    const section = next[target] ?? {};
    const line = moved.join(' ');
    next[target] = section.addition?.trim() ? { ...section, addition: `${section.addition.trim()} ${line}` } : { ...section, addition: line };
  }
  return next;
}

// =================================================================================================
// TASK-1079 r17 lane L (b, e) — advice stands once, in the plan
// =================================================================================================

/**
 * e2e r16: the safety net ("Very important if the chest pain comes at rest.", encounter 1) and the
 * amlodipine / diet advice (encounter 2) were written into the plan AND again, word for word, into
 * Patient Education & Consent. The cross-section rule only FLAGS a repeat, and the r14 safety-net rule
 * moves advice out of medication / examination / results sections but not out of education. The plan is
 * where advice belongs (r14 owner-aligned), so a sentence an education / counselling / consent section
 * writes that a plan-kind section (the current plan, follow-up or orders — stored or this turn) already
 * carries, by the dedup's own measures (verbatim, `sentencesMatch`, `isNearRepeat`), is not written
 * again. What education says that the plan does not stays; a turn without an education write, or a
 * template without one, is untouched.
 */
const EDUCATION_SECTION = /\b(?:education|counsell?ing|consent)\b/;

function withEducationRepeatsOutOfPlan(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const titleOf = (key: string) => titles.get(key) ?? key;
  const planKeys = compiled.sectionKeys.filter(
    (key) => isCurrentPlanSection(key, titleOf(key)) || routableSectionKind(key, titleOf(key)) !== undefined,
  );
  const educationKeys = compiled.sectionKeys.filter(
    (key) => turn[key] !== undefined && EDUCATION_SECTION.test(sectionWords(key, titleOf(key))) && !planKeys.includes(key),
  );
  if (planKeys.length === 0 || educationKeys.length === 0) return turn;
  const held = planKeys
    .flatMap((key) => [existing.get(key) ?? '', turn[key]?.addition ?? '', turn[key]?.revision ?? ''])
    .flatMap((text) => splitSentences(text).filter((sentence) => isEligibleSentence(sentence.text)));
  if (held.length === 0) return turn;
  const heldKeys = new Set(held.map((sentence) => normaliseForComparison(sentence.text)));
  const heldMatch = held.map((sentence) => matchForm(sentence.text));
  const heldNear = held.map((sentence) => nearForm(sentence.text));

  const next: Record<string, TurnSection> = { ...turn };
  let changed = false;
  for (const key of educationKeys) {
    const section: MutableTurnSection = { ...next[key] };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      const kept = sentences.filter((sentence) => {
        if (!isEligibleSentence(sentence.text)) return true;
        const form = matchForm(sentence.text);
        const repeat =
          heldKeys.has(normaliseForComparison(sentence.text)) ||
          heldMatch.some((candidate) => sentencesMatch(form, candidate)) ||
          isNearRepeat(nearForm(sentence.text), heldNear);
        return !repeat;
      });
      if (kept.length === sentences.length) continue;
      changed = true;
      const text = kept
        .map((sentence) => `${sentence.text}${sentence.separator}`)
        .join('')
        .trim();
      if (text.length > 0) section[field] = text;
      else delete section[field];
    }
    if (section.revision === undefined) delete section.contradiction;
    if (section.addition !== undefined || section.revision !== undefined) next[key] = section;
    else delete next[key];
  }
  return changed ? next : turn;
}

// =================================================================================================
// TASK-1092 lane W3C (F9, e2e r18) — a safety net is written whole, up to its terminal clause
// =================================================================================================

/**
 * e2e r18 (encounter 1): the doctor's safety net ran "… Take it after breakfast / Very important if the
 * chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the
 * emergency department. Do not wait" over two utterances, and the live note kept "Take it after breakfast
 * Very important if the chest pain comes at rest." — the two utterances run into one sentence and the
 * "go to the emergency department" clause, the point of it, gone (the copy guard dropped the sentence
 * that still spoke in the doctor's voice). A safety-net lead ({@link SAFETY_NET_ADVICE}) a section of the
 * turn writes WITHOUT its destination clause, while the transcript completes it within the next three
 * sentences, is written whole in the plan instead: split off the sentence it was fused to, completed
 * from the transcript in advice voice ({@link adviceInNoteVoice}), carried by the plan once. Nothing is
 * guessed: no completion in the transcript (or one that still speaks, or asks) leaves the sentence as written.
 */
const SAFETY_NET_COMPLETION_REACH = 3;

function withWholeSafetyNet(
  turn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  existing: ReadonlyMap<string, string>,
  grounding: TurnGrounding,
): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const titleOf = (key: string) => titles.get(key) ?? key;
  const planKeys = compiled.sectionKeys.filter(
    (key) =>
      isCurrentPlanSection(key, titleOf(key)) ||
      (routableSectionKind(key, titleOf(key)) !== undefined && !NOT_CURRENT_PLAN_SECTION.test(sectionWords(key, titleOf(key)))),
  );
  const target =
    planKeys.find((key) => routableSectionKind(key, titleOf(key)) === 'follow-up') ??
    compiled.sectionKeys.find((key) => isCurrentPlanSection(key, titleOf(key)));
  if (!target) return turn;
  const scope = [
    ...planKeys,
    ...compiled.sectionKeys.filter((key) => EDUCATION_SECTION.test(sectionWords(key, titleOf(key))) && !planKeys.includes(key)),
  ];
  const written = scope.filter((key) => turn[key] !== undefined);
  if (written.length === 0) return turn;
  // The transcript's sentences, utterance by utterance when the caller supplied them (the join of two
  // utterances is exactly where the stop is missing).
  const sources = grounding.utterances?.length ? grounding.utterances.map((utterance) => utterance.text) : [grounding.transcript];
  const lines = sources.map((source) =>
    splitSentences(source)
      .map((sentence) => sentence.text.trim())
      .filter((text) => text.length > 0),
  );
  const tokensOf = (text: string): string => (text.toLowerCase().match(MATCH_TOKEN) ?? []).join(' ');

  const completionOf = (segment: string): string | undefined => {
    const wanted = tokensOf(segment.replace(/[.!;,\s]+$/, ''));
    if (wanted.length === 0) return undefined;
    for (const sentences of lines) {
      const at = sentences.findIndex((sentence) => tokensOf(sentence).includes(wanted));
      if (at < 0) continue;
      const tail: string[] = [];
      for (const [offset, following] of sentences.slice(at + 1, at + 1 + SAFETY_NET_COMPLETION_REACH).entries()) {
        if (isQuestionUtterance(following)) return undefined;
        tail.push(following.replace(/[.!;,\s]+$/, ''));
        if (EMERGENCY_DESTINATION.test(following)) {
          // TASK-1092 wave-6 lane B (e2e r20) — and the short instruction that closes it ("Do not wait"),
          // which was otherwise written alone under Patient Education.
          const closing = sentences[at + 2 + offset];
          if (closing && isSafetyNetCloser(closing)) tail.push(safetyNetCloserText(closing));
          return adviceInNoteVoice('safety-net', [segment.replace(/[.!;,\s]+$/, ''), ...tail]);
        }
      }
    }
    return undefined;
  };

  let carried = scope.some(
    (key) =>
      EMERGENCY_DESTINATION.test(existing.get(key) ?? '') ||
      [turn[key]?.addition, turn[key]?.revision].some((text) => text !== undefined && EMERGENCY_DESTINATION.test(text)),
  );
  const next: Record<string, TurnSection> = { ...turn };
  const completed: string[] = [];
  let changed = false;
  for (const key of written) {
    const section: MutableTurnSection = { ...next[key] };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      let rewritten = false;
      const parts: string[] = [];
      for (const sentence of splitSentences(value)) {
        const lead = isEligibleSentence(sentence.text) && !EMERGENCY_DESTINATION.test(sentence.text) ? SAFETY_NET_ADVICE.exec(sentence.text) : null;
        // The lead opens a clause: a capitalised word the previous sentence ran into without a stop.
        const at = lead?.index ?? 0;
        const fused = lead !== null && at > 0 && /^\p{Lu}/u.test(sentence.text.slice(at)) && /[\p{L}\p{N}]\s+$/u.test(sentence.text.slice(0, at));
        const segment = lead ? (fused ? sentence.text.slice(at) : sentence.text) : '';
        const completion = lead && !EMERGENCY_DESTINATION.test(segment) ? completionOf(segment) : undefined;
        if (!lead || !completion) {
          parts.push(`${sentence.text}${sentence.separator}`);
          continue;
        }
        rewritten = true;
        if (fused)
          parts.push(
            `${sentence.text
              .slice(0, at)
              .trim()
              .replace(/[.!?]*$/, '.')}${sentence.separator || ' '}`,
          );
        if (!carried) {
          // TASK-1092 gfix2 — a lead the plan itself writes is completed in its place: moved to the end it
          // left "Do not wait." (the doctor's next words) orphaned ahead of the orders (e2e r15 frame).
          if (key === target) parts.push(`${completion}${sentence.separator || ' '}`);
          else completed.push(completion);
          carried = true;
        }
      }
      if (!rewritten) continue;
      changed = true;
      const text = parts.join('').trim();
      if (text.length > 0) section[field] = text;
      else delete section[field];
    }
    if (section.revision === undefined) delete section.contradiction;
    if (section.addition !== undefined || section.revision !== undefined) next[key] = section;
    else delete next[key];
  }
  if (!changed) return turn;
  if (completed.length > 0) {
    const section = next[target] ?? {};
    const line = completed.join(' ');
    next[target] = section.addition?.trim() ? { ...section, addition: `${section.addition.trim()} ${line}` } : { ...section, addition: line };
  }
  return next;
}

/** The closer without its end punctuation and a reply the ASR ran into it ("Do not wait Understood"). */
function safetyNetCloserText(text: string): string {
  return text
    .trim()
    .replace(/[.!;,\s]+$/, '')
    .replace(TRAILING_ACKNOWLEDGEMENT, '')
    .replace(/[.!;,\s]+$/, '');
}

/** A safety net's closing instruction: "Do not wait", "Don't delay" — four words at most. */
const SAFETY_NET_CLOSER = /^(?:do not|don't|never)\b/i;
const SAFETY_NET_CLOSER_MAX_WORDS = 4;

function isSafetyNetCloser(text: string): boolean {
  const body = safetyNetCloserText(text);
  return SAFETY_NET_CLOSER.test(body) && body.split(/\s+/).length <= SAFETY_NET_CLOSER_MAX_WORDS && !/\?/.test(text);
}

/**
 * TASK-1092 wave-6 lane B (e2e r20, encounter 1) — Patient Education & Consent read "Do not wait." on its
 * own: the closing words of the doctor's safety net, whose body the plan carried. A sentence of
 * {@link SAFETY_NET_CLOSER_MAX_WORDS} words or fewer (no digits) that a LONGER safety-net sentence of the
 * plan / follow-up / education sections (stored or this turn) already contains, word for word, is that
 * sentence's fragment and is not written again anywhere.
 */
function withoutOrphanSafetyNetFragments(turn: ParsedTurn, compiled: CompiledDocumentTemplate, existing: ReadonlyMap<string, string>): ParsedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const titleOf = (key: string) => titles.get(key) ?? key;
  const scope = compiled.sectionKeys.filter(
    (key) =>
      isCurrentPlanSection(key, titleOf(key)) ||
      routableSectionKind(key, titleOf(key)) !== undefined ||
      EDUCATION_SECTION.test(sectionWords(key, titleOf(key))),
  );
  const words = (text: string) =>
    ` ${spacedForm(text)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()} `;
  const nets = scope
    .flatMap((key) => [existing.get(key) ?? '', turn[key]?.addition ?? '', turn[key]?.revision ?? ''])
    .flatMap((text) => splitSentences(text).map((sentence) => sentence.text))
    .filter((text) => EMERGENCY_DESTINATION.test(text) || SAFETY_NET_ADVICE.test(text))
    .map(words);
  if (nets.length === 0) return turn;
  return withSentencesRewritten(turn, (sentence) => {
    if (/\d/.test(sentence) || sentence.trim().split(/\s+/).length > SAFETY_NET_CLOSER_MAX_WORDS) return sentence;
    const form = words(sentence);
    return form.trim().length > 0 && nets.some((net) => net !== form && net.includes(form)) ? null : sentence;
  });
}

// =================================================================================================
// TASK-1079 r17 lane L (f) — a question the clinician asked is not narrated as the patient's
// =================================================================================================

/**
 * e2e r16 (encounter 1): Presenting Complaints read "The patient asked how long the tightness lasts and
 * if it goes anywhere." — the DOCTOR's questions ("How long does the tightness last?" / "And does it go
 * anywhere?"), which the live transcript gives the model without a speaker. The client declares a
 * `speaker_label` per microphone, so the flush hands `applyTurn` the utterances WITH it
 * ({@link TurnGrounding.utterances}). A "the patient asked …" sentence whose words the clinician's
 * QUESTIONS carry ({@link NARRATED_QUESTION_CLINICIAN_COVERAGE}) and the other speakers' questions do not
 * ({@link NARRATED_QUESTION_PATIENT_COVERAGE}) is the clinician's question, narrated — and a narrated
 * question is no note text (r15). The patient's own question ("The patient asked if aspirin is safe …")
 * stays, and without speaker labels nothing is judged.
 */
const NARRATED_PATIENT_QUESTION = /^(?:the )?patient (?:also |then )?(?:asked|enquired|inquired|wondered|questioned)\b/;
// TASK-1100 OD-3 / PB-4 — `nurse` is NOT here: a nurse is `ATTENDANT`, and turn rules judge the clinician only.
// A tenant that shows "Nurse" as the ATTENDANT display label therefore never makes the nurse a clinician.
const CLINICIAN_SPEAKER = /\b(?:doctor|dr|clinician|physician|consultant|provider|surgeon)\b/i;

/** TASK-1100 — an utterance says who spoke when it carries label text OR a declared role. */
function isLabelledUtterance(utterance: SpokenUtterance): boolean {
  return Boolean(utterance.speaker) || utterance.role !== undefined;
}

/**
 * TASK-1100 OD-3 — the ONE clinician predicate of every speaker-judged rule. A declared role is judged
 * first (`CLINICIAN` only); without one, the label text against {@link CLINICIAN_SPEAKER}.
 */
function isClinicianUtterance(utterance: SpokenUtterance): boolean {
  if (utterance.role !== undefined) return utterance.role === 'CLINICIAN';
  return utterance.speaker !== undefined && CLINICIAN_SPEAKER.test(utterance.speaker);
}
const INTERROGATIVE_START =
  /^(?:(?:and|so|okay|ok|now|well)[\s,]+)*(?:how|what|when|where|why|who|which|do|does|did|is|are|was|were|have|has|had|can|could|will|would|should|shall|any)\b/i;
const QUESTION_WORDS: ReadonlySet<string> = new Set(['how', 'what', 'when', 'where', 'why', 'who', 'which', 'whether', 'does', 'did']);
const NARRATED_QUESTION_CLINICIAN_COVERAGE = 0.75;
const NARRATED_QUESTION_PATIENT_COVERAGE = 0.5;

function isQuestionUtterance(text: string): boolean {
  const trimmed = text.trim();
  return /\?/.test(trimmed) || INTERROGATIVE_START.test(trimmed);
}

function questionStems(text: string): string[] {
  return contentTokens(text)
    .filter((token) => !NUMBER_TOKEN.test(token) && !QUESTION_WORDS.has(token))
    .map(nearStem);
}

function withoutClinicianQuestionsNarratedAsPatients(turn: ParsedTurn, grounding: TurnGrounding): ParsedTurn {
  const utterances = grounding.utterances;
  if (!utterances || !utterances.some(isLabelledUtterance)) return turn;
  const clinicianStems = new Set<string>();
  const otherStems = new Set<string>();
  for (const utterance of utterances) {
    if (!isLabelledUtterance(utterance) || !isQuestionUtterance(utterance.text)) continue;
    const into = isClinicianUtterance(utterance) ? clinicianStems : otherStems;
    for (const stem of questionStems(utterance.text)) into.add(stem);
  }
  if (clinicianStems.size === 0) return turn;

  const next: Record<string, TurnSection> = {};
  let changed = false;
  for (const [key, section] of Object.entries(turn)) {
    const kept: MutableTurnSection = { ...section };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      const survivors = sentences.filter((sentence) => {
        const form = placeholderForm(sentence.text).replace(SENTENCE_LABEL, '');
        const lead = NARRATED_PATIENT_QUESTION.exec(form);
        if (!lead) return true;
        const stems = questionStems(form.slice(lead[0].length));
        if (stems.length === 0) return true;
        const share = (held: ReadonlySet<string>) => stems.filter((stem) => held.has(stem)).length / stems.length;
        return !(share(clinicianStems) >= NARRATED_QUESTION_CLINICIAN_COVERAGE && share(otherStems) < NARRATED_QUESTION_PATIENT_COVERAGE);
      });
      if (survivors.length === sentences.length) continue;
      changed = true;
      const text = survivors
        .map((sentence) => `${sentence.text}${sentence.separator}`)
        .join('')
        .trim();
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    if (kept.revision === undefined) delete kept.contradiction;
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
    else changed = true;
  }
  return changed ? next : turn;
}

// =================================================================================================
// TASK-1092 lane N2 (e2e r17 rerun, F9) — what the consultation did not say is not written as if it had
// =================================================================================================

/**
 * `turn` with each eligible sentence replaced by what `rewrite` returns for it (`null` drops it), in
 * additions and revisions alike; `turn` itself when nothing changed.
 */
function withSentencesRewritten(turn: ParsedTurn, rewrite: (sentence: string) => string | null): ParsedTurn {
  const next: Record<string, TurnSection> = {};
  let changed = false;
  for (const [key, section] of Object.entries(turn)) {
    const kept: MutableTurnSection = { ...section };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      let fieldChanged = false;
      const survivors = sentences.flatMap((sentence) => {
        if (!isEligibleSentence(sentence.text)) return [sentence];
        const text = rewrite(sentence.text);
        if (text === sentence.text) return [sentence];
        fieldChanged = true;
        return text === null || text.trim().length === 0 ? [] : [{ ...sentence, text }];
      });
      if (!fieldChanged) continue;
      changed = true;
      const text = survivors
        .map((sentence) => `${sentence.text}${sentence.separator}`)
        .join('')
        .trim();
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    if (kept.revision === undefined) delete kept.contradiction;
    if (kept.addition !== undefined || kept.revision !== undefined) next[key] = kept;
    else changed = true;
  }
  return changed ? next : turn;
}

/** A sentence's comparison form without its bullet and its "<label>: " lead. */
function narrationForm(sentence: string): string {
  return placeholderForm(sentence).replace(SENTENCE_LABEL, '');
}

/**
 * (b) e2e r17 rerun, encounter 1: Patient Education & Consent read "Consent obtained for discussion of
 * allergies." — nobody in the consultation spoke of consent. A sentence claiming consent stands only
 * when a line the clinician said (the whole transcript, without speaker labels) speaks of consent,
 * agreement or permission.
 */
const CONSENT_CLAIM = /\bconsent(?:s|ed|ing)?\b/i;
const CONSENT_SPOKEN = /\b(?:consent\w*|agree\w*|permission)\b/i;

/**
 * (g) e2e r17 rerun, encounter 2: Plan of Care – Current read "The patient reported that he should stop
 * going to the office if he climbs those stairs every day …" — the wife's QUESTION ("Doctor, Should he
 * stop going to the office he climbs those stairs every day", on the patient's microphone). A "the
 * patient reported / said / stated …" sentence whose words a QUESTION of the transcript carries
 * ({@link REPORTED_QUESTION_MATCH}, more than any statement does) is a question, not a report.
 */
const REPORTED_LEAD =
  /^(?:the )?patient (?:also |then )?(?:reported|reports|said|says|stated|states|mentioned|mentions|told|tells|explained)(?: (?:the doctor|us))?(?: that)?\b/;
/** A vocative before a question ("Doctor, should he …"). */
const VOCATIVE_LEAD = /^(?:(?:doctor|dr|sir|madam|ma'am|nurse)\.?\s*,?\s+)/i;
const REPORTED_QUESTION_MATCH = 0.5;

/**
 * (f) e2e r17 rerun, encounter 2: Treatment History & Response read "The patient confirmed taking
 * Metformin 1000mg twice daily in the morning." — this visit RAISED metformin to 1000 mg ("I am
 * increasing Metformin to 1000mg twice daily"). A sentence saying the patient takes a drug at a dose the
 * transcript changes or starts it at (a non-question line naming the drug, the dose and a change verb)
 * states a dose nobody was taking yet; it is not written.
 */
const TAKING_CLAIM = /\b(?:taking|takes|took|is on|was on|has been on|have been on|uses|using)\b/i;
const NOTE_DRUG_DOSE = /\b([a-z][a-z-]{2,})\s+(\d[\d,]*(?:\.\d+)?)\s*(?:mg|mcg|µg|g|ml|iu|units?|milligrams?|micrograms?)\b/gi;
const DOSE_CHANGE_VERB = /\b(?:increas|decreas|reduc|rais|lower|chang|switch|titrat|doubl|halv|start)\w*/i;

function digitsOf(value: string): string {
  return value.replace(/,/g, '');
}

/**
 * TASK-1092 lane W3C (F9, e2e r18) — "The nurse suggested that the tightness on exertion could be
 * angina …" (Diagnosis) and "The nurse advised to rule out the heart first …" (Plan): the DOCTOR said it;
 * the nurse's only line was measuring the blood pressure. A sentence that attributes speech to someone
 * ("The <role> suggested / said / advised …") stands only when a line that role spoke states its words
 * ({@link REPORTED_SPEECH_MATCH}). With speaker labels a role's lines are the utterances labelled with
 * it; without them only a third party's attribution can be judged (a doctor's or patient's cannot), by
 * the transcript sentences that name the role. The patient's own reports are {@link REPORTED_LEAD}'s.
 */
const REPORTED_SPEECH_LEAD =
  /^(?:the )?(doctor|physician|clinician|consultant|nurse|wife|husband|daughter|son|mother|father|companion|caregiver|carer|relative) (?:also |then )?(?:suggested|suggests|said|says|stated|states|mentioned|mentions|explained|explains|advised|advises|told|tells|recommended|recommends|thought|believed|noted|indicated)(?: (?:the patient|us|him|her|them))?(?: that| to)?\b/i;
const REPORTED_SPEECH_MATCH = 0.5;
const CLINICIAN_ROLE = /^(?:doctor|physician|clinician|consultant)$/;
/**
 * TASK-1100 (review B) — the declared {@link SpeakerRole} a reported-speech lead names, when it names
 * one: a clinician word is `CLINICIAN`, a nurse is `ATTENDANT` (OD-3). Family words name no role.
 */
function leadSpeakerRole(role: string): SpeakerRole | undefined {
  if (CLINICIAN_ROLE.test(role)) return 'CLINICIAN';
  return role === 'nurse' ? 'ATTENDANT' : undefined;
}

function speechAttributionUnsupported(form: string, grounding: TurnGrounding): boolean {
  const lead = REPORTED_SPEECH_LEAD.exec(form);
  if (!lead) return false;
  const role = lead[1]!.toLowerCase();
  const stems = claimStems(form.slice(lead[0].length));
  if (stems.length === 0) return false;
  const labelled = grounding.utterances?.some(isLabelledUtterance) === true;
  let lines: string[];
  if (labelled) {
    // TASK-1100 OD-3 — a declared role answers "did the clinician / the nurse say it" before the label
    // text does, so a tenant label ("Attendant", "Sister") on the ATTENDANT role still counts (review B).
    const declared = leadSpeakerRole(role);
    const speaks = (utterance: SpokenUtterance): boolean =>
      declared !== undefined && utterance.role !== undefined
        ? utterance.role === declared
        : utterance.speaker !== undefined &&
          (CLINICIAN_ROLE.test(role)
            ? /\b(?:doctor|dr|clinician|physician|consultant)\b/i.test(utterance.speaker)
            : new RegExp(`\\b${role}\\b`, 'i').test(utterance.speaker));
    lines = grounding.utterances!.filter(speaks).flatMap((utterance) => splitSentences(utterance.text).map((s) => s.text));
  } else {
    // Without labels who spoke a doctor's or patient's line is unknowable; a third party is judged by the transcript naming them.
    if (CLINICIAN_ROLE.test(role)) return false;
    const named = new RegExp(`\\b${role}\\b`, 'i');
    lines = transcriptSentences(grounding).filter((sentence) => named.test(sentence));
  }
  return !lines.some((line) => {
    const held = new Set(claimStems(line));
    return stems.filter((stem) => held.has(stem)).length / stems.length >= REPORTED_SPEECH_MATCH;
  });
}

function clinicianLines(grounding: TurnGrounding): string[] {
  const utterances = grounding.utterances;
  if (utterances && utterances.some(isLabelledUtterance)) {
    return utterances.filter(isClinicianUtterance).map((utterance) => utterance.text);
  }
  return [grounding.transcript];
}

/** Every transcript sentence, from the utterances when the caller supplied them. */
function transcriptSentences(grounding: TurnGrounding): string[] {
  const texts = grounding.utterances?.map((utterance) => utterance.text) ?? [grounding.transcript];
  return texts.flatMap((text) => splitSentences(text).map((sentence) => sentence.text));
}

function isAskedLine(text: string): boolean {
  return isQuestionUtterance(text.trim().replace(VOCATIVE_LEAD, ''));
}

function claimStems(text: string): string[] {
  return contentTokens(text)
    .filter((token) => !NUMBER_TOKEN.test(token))
    .map(nearStem)
    .filter((stem) => !NEAR_REPEAT_FILLER.has(stem));
}

function withoutUnspokenNarration(turn: ParsedTurn, grounding: TurnGrounding): ParsedTurn {
  const consentSpoken = clinicianLines(grounding).some((line) => CONSENT_SPOKEN.test(line));
  const lines = transcriptSentences(grounding).map((text) => ({ asked: isAskedLine(text), stems: new Set(claimStems(text)) }));
  const changedDoses = transcriptSentences(grounding)
    .filter((text) => !/\?\s*$/.test(text) && DOSE_CHANGE_VERB.test(text))
    .map((text) => withSpokenNumbersAsDigits(text).toLowerCase());

  const reportedQuestion = (form: string): boolean => {
    // TASK-1092 gfix — only with the utterances' own boundaries: ASR finals carry no closing stop, so a
    // joined transcript runs the statements before a question into one "sentence" ending in "?" ("… The
    // tightness is a bit better today … should I come back?"), and a plain third-person restatement of
    // the patient's words read as a question. Nothing is guessed without them.
    if (!grounding.utterances?.length) return false;
    const lead = REPORTED_LEAD.exec(form);
    if (!lead) return false;
    const stems = claimStems(form.slice(lead[0].length));
    if (stems.length === 0) return false;
    let asked = 0;
    let stated = 0;
    for (const line of lines) {
      const share = stems.filter((stem) => line.stems.has(stem)).length / stems.length;
      if (line.asked) asked = Math.max(asked, share);
      else stated = Math.max(stated, share);
    }
    return asked >= REPORTED_QUESTION_MATCH && asked > stated;
  };
  const changedDoseTaken = (sentence: string): boolean => {
    if (!TAKING_CLAIM.test(sentence)) return false;
    for (const match of sentence.matchAll(NOTE_DRUG_DOSE)) {
      const drug = new RegExp(`\\b${match[1]!.toLowerCase()}\\b`);
      const dose = new RegExp(`(?<![\\d.,])${digitsOf(match[2]!).replace('.', '\\.')}(?![\\d.])`);
      if (changedDoses.some((line) => drug.test(line) && dose.test(digitsOf(line)))) return true;
    }
    return false;
  };

  const speakers = speakerLines(grounding);
  return withSentencesRewritten(turn, (sentence) => {
    const form = narrationForm(sentence);
    if (CONSENT_CLAIM.test(form) && !consentSpoken) return null;
    if (reportedQuestion(form) || changedDoseTaken(sentence) || speechAttributionUnsupported(form, grounding)) return null;
    if (speakers && (adviceFromOthersQuestion(form, speakers) || echoedQuestion(sentence, speakers))) return null;
    return speakers ? withSpeechAttributionFollowingSpeakers(sentence, form, speakers) : sentence;
  });
}

// =================================================================================================
// TASK-1092 wave-6 lane B (e2e r20) — a statement the later transcript contradicts is corrected
// =================================================================================================

/**
 * R20-2 — encounter 1's live note read "Associated symptoms include feeling a little short of breath and
 * some sweating." The doctor asked "Any sweating, palpitations, or fainting", and the patient answered "No
 * sweating and no fainting, palpitations, no". A symptom a transcript line DENIES ("no X", "denies X",
 * "without X", "X, no"), which no later line affirms, is not written as present: the clause that asserts
 * it goes and the denial is written ("Denies sweating." — "No swelling." when a clinician's line stated
 * the negative). Only symptom-like words are judged (an -ing / -ness / -ache word, or {@link SYMPTOM_WORDS}),
 * so "No, only when I walk fast" denies nothing. A later line affirms only when it is no question, no
 * condition or advice ("… or you feel sweaty or faint, go straight to the emergency department" is a
 * safety net, not a symptom) and the word is not negated there.
 */
const SYMPTOM_WORDS: ReadonlySet<string> = new Set(
  (
    'pain fever cough nausea palpitations palpitation rash sweats sweat swelling faint dizziness breathlessness vomiting ' +
    'diarrhoea diarrhea bleeding chills wheeze syncope orthopnoea orthopnea oedema edema itching numbness weakness ' +
    'fatigue tiredness cramps cramp murmur discharge lump tenderness headache headaches'
  ).split(' '),
);
const DENIAL_LEAD = /\b(?:no|denies|denied|without|never had|not had|negative for)\s+(?:any\s+)?([\p{L}]{4,})/giu;
const DENIAL_TAIL = /([\p{L}]{4,})\s*,?\s+no\s*[.!]?\s*$/iu;
/** A line that states no fact about the patient: a condition, advice, or a safety net. */
const NOT_A_REPORT = /\b(?:if|in case|unless|whenever|please|emergency)\b/i;
const NEGATOR = /^(?:no|not|denies|denied|deny|without|never|nor|negative|absent|none)$/;
const NEGATION_REACH = 4;
/** A note sentence that reports the patient's symptoms (the only kind R20-2 corrects). */
const SYMPTOM_ASSERTION =
  /\b(?:reports?|reported|complain\w*|symptoms?|feels?|feeling|felt|experienc\w*|has|have|had|having|with|includ\w*|associated|presents?|presenting|describes?|described|notes?|noted)\b/i;
const CLAUSE_SEPARATOR = /\s*;\s*|,\s*(?:and|or)\s+|,\s*|\s+(?:and|or)\s+/g;
const ASSERTION_FILLER =
  /^(?:associated|symptoms?|include|includes|including|patient|also|some|little|reports?|reported|feels?|feeling|has|have|with)$/;

interface StatedDenial {
  readonly stem: string;
  readonly word: string;
  readonly byClinician: boolean;
}

function isSymptomWord(word: string): boolean {
  return SYMPTOM_WORDS.has(word) || /(?:ing|ness|aches?|itis)$/.test(word);
}

/** The words of `text` in order, lower-cased (any script). */
function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}']+/gu) ?? [];
}

/** True when `text` names `stem` with no negator in the {@link NEGATION_REACH} words before it. */
function namesUnnegated(text: string, stem: string): boolean {
  const words = wordsOf(text);
  return words.some(
    (word, at) => nearStem(word) === stem && !words.slice(Math.max(0, at - NEGATION_REACH), at).some((before) => NEGATOR.test(before)),
  );
}

function statedDenials(grounding: TurnGrounding): StatedDenial[] {
  const lines = grounding.utterances?.length
    ? grounding.utterances.flatMap((utterance) =>
        splitSentences(utterance.text).map((sentence) => ({
          text: sentence.text,
          clinician: isClinicianUtterance(utterance),
        })),
      )
    : // Without utterance boundaries the ASR finals run together ("… with these episodes No sweating …"):
      // a capitalised word right after a lower-case one is read as where the next utterance starts.
      transcriptSentences(grounding)
        .flatMap((text) => text.split(/(?<=[\p{Ll}\p{N}])\s+(?=\p{Lu}\p{Ll})/u))
        .map((text) => ({ text, clinician: false }));
  const reports = lines.map((line) => !isAskedLine(line.text) && !NOT_A_REPORT.test(line.text));
  const denied = new Map<string, { word: string; at: number; byClinician: boolean }>();
  lines.forEach((line, at) => {
    if (!reports[at]) return;
    const words = [...line.text.matchAll(DENIAL_LEAD)].map((match) => match[1]!.toLowerCase());
    const tail = DENIAL_TAIL.exec(line.text);
    if (tail) words.push(tail[1]!.toLowerCase());
    for (const word of words) if (isSymptomWord(word)) denied.set(nearStem(word), { word, at, byClinician: line.clinician });
  });
  return [...denied.entries()]
    .filter(([stem, denial]) => !lines.some((line, at) => at > denial.at && reports[at] && namesUnnegated(line.text, stem)))
    .map(([stem, denial]) => ({ stem, word: denial.word, byClinician: denial.byClinician }));
}

/** A sentence about an earlier time: today's denial does not contradict "palpitations reported previously". */
const EARLIER_TIME = /\b(?:previously|in the past|history of|prior|earlier|last visit|before|years? ago|months? ago)\b/i;

function withoutDeniedSymptoms(sentence: string, denials: readonly StatedDenial[]): string {
  if (denials.length === 0 || !SYMPTOM_ASSERTION.test(sentence) || NOT_A_REPORT.test(sentence) || EARLIER_TIME.test(sentence)) return sentence;
  const bullet = /^\s*(?:[-*•–—]+|\d+[.)])\s+/.exec(sentence)?.[0] ?? '';
  const body = sentence.slice(bullet.length).replace(/[.!;,\s]+$/, '');
  // The clauses, each with the separator before it.
  const clauses: { text: string; separator: string }[] = [];
  let from = 0;
  let separator = '';
  for (const match of body.matchAll(CLAUSE_SEPARATOR)) {
    clauses.push({ text: body.slice(from, match.index), separator });
    separator = match[0];
    from = match.index + match[0].length;
  }
  clauses.push({ text: body.slice(from), separator });
  // Negation is read across the whole sentence: in "No sweating or fainting" the `no` governs both.
  const asserted = denials.filter((denial) => namesUnnegated(body, denial.stem));
  if (asserted.length === 0) return sentence;
  const removed: StatedDenial[] = [];
  const kept = clauses.filter((clause) => {
    const hit = asserted.find((denial) => namesUnnegated(clause.text, denial.stem));
    if (!hit) return true;
    if (!removed.includes(hit)) removed.push(hit);
    return false;
  });
  if (removed.length === 0) return sentence;
  const rest = kept
    .map((clause, index) => (index === 0 ? clause.text : `${clause.separator}${clause.text}`))
    .join('')
    .trim()
    .replace(/^[,;\s]+|[,;\s]+$/g, '');
  const lead = removed.every((denial) => denial.byClinician) ? 'No' : 'Denies';
  const denialSentence = `${lead} ${removed.map((denial) => denial.word).join(' or ')}.`;
  const specific = contentTokens(rest).filter((token) => !ASSERTION_FILLER.test(token));
  return specific.length >= 2 ? `${bullet}${capitalised(rest)}. ${denialSentence}` : `${bullet}${denialSentence}`;
}

/**
 * Stale dose — encounter 2's Treatment History & Response kept "The patient is on metformin 500
 * milligrams twice a day" after the doctor said "I am increasing Metformin to 1000mg twice daily". A
 * sentence that states a drug at another dose as CURRENT ("is on", "takes", "current", "continues") once
 * a clinician order changed that drug's dose is corrected: its present tense becomes past ("was on") and
 * the change follows it, in note voice ("Metformin increased to 1000mg twice daily."), unless the section
 * already states the new dose. An earlier record, a previous visit, a past-tense sentence and the order
 * itself are left as written.
 */
const DOSE_CHANGE_ORDER =
  /^(increas|decreas|reduc|rais|lower|chang|switch|titrat)\w*\s+(?:the\s+)?(?:dose\s+of\s+)?([a-z][a-z-]{2,})(?:\s+dose)?\s+(?:from\s+[^,;]*?\s+)?to\s+(\d[\d,]*(?:\.\d+)?)(\s*)(mg|mcg|µg|g|ml|iu|units?|milligrams?|micrograms?)\b([^,;.]*)/i;
const DOSE_CHANGE_PAST: Readonly<Record<string, string>> = {
  increas: 'increased',
  decreas: 'decreased',
  reduc: 'reduced',
  rais: 'raised',
  lower: 'lowered',
  chang: 'changed',
  switch: 'switched',
  titrat: 'titrated',
};
const DOSE_CHANGE_WORD = /\b(?:increas|decreas|reduc|rais|lower|chang|switch|titrat)\w*/i;
const CURRENT_DOSE_CLAIM =
  /\b(?:is|are)\s+(?:currently\s+|still\s+|already\s+)?(?:on|taking)\b|\btakes\b|\bcurrent(?:ly)?\b|\bcontinu\w*|\bremains? on\b/i;
const EARLIER_STATEMENT = /\b(?:earlier record|clinic record|previous (?:visit|plan|record)|last visit|prior (?:visit|record)|encounter \d)/i;

interface DoseChange {
  readonly drug: string;
  readonly dose: string;
  readonly update: string;
}

function statedDoseChanges(grounding: TurnGrounding): DoseChange[] {
  const sources = grounding.utterances?.some(isLabelledUtterance)
    ? grounding.utterances.filter(isClinicianUtterance).map((utterance) => utterance.text)
    : grounding.utterances?.length
      ? grounding.utterances.map((utterance) => utterance.text)
      : [grounding.transcript];
  const changes = new Map<string, DoseChange>();
  for (const item of sources.flatMap((source) => statedPlanItems(source)).flatMap((item) => splitSentences(item).map((s) => s.text))) {
    const order = DOSE_CHANGE_ORDER.exec(withOrderFirst(item.trim()));
    if (!order) continue;
    const drug = order[2]!.toLowerCase();
    const dose = digitsOf(order[3]!);
    const tail = order[6]!.replace(/\s+$/, '');
    changes.set(drug, {
      drug,
      dose,
      update: `${capitalised(drug)} ${DOSE_CHANGE_PAST[order[1]!.toLowerCase()] ?? 'changed'} to ${order[3]}${order[4]}${order[5]}${tail}.`,
    });
  }
  return [...changes.values()];
}

function withCurrentDoses(sentence: string, changes: readonly DoseChange[], held: string): string {
  if (changes.length === 0 || DOSE_CHANGE_WORD.test(sentence) || EARLIER_STATEMENT.test(sentence) || CLINIC_RECORD_LABEL_LEAD.test(sentence))
    return sentence;
  if (!CURRENT_DOSE_CLAIM.test(sentence)) return sentence;
  const spoken = withSpokenNumbersAsDigits(sentence);
  const stale = changes.filter((change) =>
    [...spoken.matchAll(NOTE_DRUG_DOSE)].some((match) => match[1]!.toLowerCase() === change.drug && digitsOf(match[2]!) !== change.dose),
  );
  if (stale.length === 0) return sentence;
  const tensed = sentence
    .replace(/\bis\s+(?:currently\s+|still\s+|already\s+)?on\b/i, 'was on')
    .replace(/\bare\s+(?:currently\s+|still\s+|already\s+)?on\b/i, 'were on')
    .replace(/\b(?:is|are)\s+(?:currently\s+|still\s+)?taking\b/i, 'was taking')
    .replace(/\btakes\b/i, 'was taking');
  const heldForm = digitsOf(withSpokenNumbersAsDigits(`${held} ${sentence}`)).toLowerCase();
  const updates = stale
    .filter((change) => !(new RegExp(`\\b${change.drug}\\b`).test(heldForm) && new RegExp(`(?<![\\d.])${change.dose}(?![\\d.])`).test(heldForm)))
    .map((change) => change.update);
  const closed = /[.!]$/.test(tensed.trim()) ? tensed.trim() : `${tensed.trim()}.`;
  return updates.length === 0 ? tensed : [closed, ...updates].join(' ');
}

/** The R20-2 and stale-dose corrections, as one sentence rewrite over `held` (the section's other text). */
type StatementCorrector = (sentence: string, held: string) => string;

function statementCorrector(grounding: TurnGrounding): StatementCorrector | undefined {
  const denials = statedDenials(grounding);
  const changes = statedDoseChanges(grounding);
  if (denials.length === 0 && changes.length === 0) return undefined;
  return (sentence, held) => withCurrentDoses(withoutDeniedSymptoms(sentence, denials), changes, held);
}

/**
 * `text` with every eligible sentence corrected; `text` itself when nothing changed. A line that opens as
 * an earlier record or an earlier visit ("Earlier record (2026-06-20): … Occasional palpitations reported
 * previously.") is the record's, every sentence of it, and is left as written. `held` is the section's
 * other text (the stale-dose rule's "already stated" check); `text` itself when omitted.
 */
function withCorrectedStatements(text: string, correct: StatementCorrector, held: string = text): string {
  let changed = false;
  const lines = text.split('\n').map((line) => {
    if (CLINIC_RECORD_LABEL_LEAD.test(line) || EARLIER_STATEMENT.test(line.slice(0, 60))) return line;
    const sentences = splitSentences(line);
    const lead = line.slice(0, line.length - line.trimStart().length);
    const out = sentences.map((sentence) => {
      if (!isEligibleSentence(sentence.text)) return `${sentence.text}${sentence.separator}`;
      const next = correct(sentence.text, held);
      if (next !== sentence.text) changed = true;
      return `${next}${sentence.separator}`;
    });
    return `${lead}${out.join('')}`.trimEnd();
  });
  return changed ? lines.join('\n').trim() : text;
}

// =================================================================================================
// TASK-1092 wave-5 lane C (e2e r19 rerun) — who spoke a line decides how the note may report it
// =================================================================================================

/** One transcript sentence with whether a clinician spoke it and whether it asks. */
interface SpokenLine {
  readonly clinician: boolean;
  readonly asked: boolean;
  readonly stems: ReadonlySet<string>;
}

/** The labelled transcript sentences, or `undefined` when no utterance carries a speaker (nothing is guessed then). */
function speakerLines(grounding: TurnGrounding): SpokenLine[] | undefined {
  const utterances = grounding.utterances;
  if (!utterances || !utterances.some(isLabelledUtterance)) return undefined;
  return utterances.filter(isLabelledUtterance).flatMap((utterance) =>
    splitSentences(utterance.text).map((sentence) => ({
      clinician: isClinicianUtterance(utterance),
      asked: isAskedLine(sentence.text),
      stems: new Set(claimStems(sentence.text)),
    })),
  );
}

/** The best share of `stems` one of `lines` carries. */
function bestShare(stems: readonly string[], lines: readonly SpokenLine[]): number {
  if (stems.length === 0) return 0;
  return Math.max(0, ...lines.map((line) => stems.filter((stem) => line.stems.has(stem)).length / stems.length));
}

/**
 * N-R19-4 — encounter 2's plan read "The patient was advised to stop going to the office if he climbs
 * those stairs every day." The wife ASKED it ("Doctor, should he stop going to the office he climbs those
 * stairs every day", on the patient's microphone); the doctor answered "He can go to work". Advice whose
 * words a NON-clinician's question carries ({@link ADVICE_QUESTION_MATCH}) better than any clinician line
 * is the question, inverted, and is not written.
 */
const ADVICE_CLAIM_LEAD =
  /^(?:(?:the )?patient (?:was|is|has been) (?:also )?(?:advised|told|instructed|recommended|counsell?ed)|(?:the )?(?:doctor|clinician|physician|consultant) (?:also )?(?:advised|told|instructed|recommended)(?: the patient)?|advised)(?: (?:not )?to| that)?\b/;
const ADVICE_QUESTION_MATCH = 0.5;

function adviceFromOthersQuestion(form: string, lines: readonly SpokenLine[]): boolean {
  const lead = ADVICE_CLAIM_LEAD.exec(form);
  if (!lead) return false;
  const stems = claimStems(form.slice(lead[0].length));
  if (stems.length === 0) return false;
  const asked = bestShare(
    stems,
    lines.filter((line) => !line.clinician && line.asked),
  );
  return (
    asked >= ADVICE_QUESTION_MATCH &&
    asked >
      bestShare(
        stems,
        lines.filter((line) => line.clinician),
      )
  );
}

/**
 * N-R19-4 — "Yes! Any black stools or bleeding gums since starting it?": the doctor's QUESTION, copied
 * into Presenting Complaints. A sentence that is itself a question (a closing `?` after an interrogative
 * opener) and that a spoken question carries ({@link ECHOED_QUESTION_MATCH}) is not note text.
 */
const ECHOED_QUESTION_MATCH = 0.75;

function echoedQuestion(sentence: string, lines: readonly SpokenLine[]): boolean {
  const body = sentence.trim().replace(/^\s*(?:[-*•–—]+|\d+[.)])\s+/, '');
  const closed = /\?\s*$/.test(body);
  // TASK-1092 wave-6 lane B (X8, e2e r20) — "Any tightness at all while walking from the lab to here.":
  // the ASR closed the doctor's question with a stop, and the model copied it so. Without the `?` only an
  // opener no declarative note sentence starts with counts ("Has had chest pain" is a statement), and
  // only a CLINICIAN's question may carry it.
  if (closed ? !INTERROGATIVE_OPENER.test(body) : !UNCLOSED_QUESTION_OPENER.test(body)) return false;
  const stems = claimStems(body);
  return (
    stems.length > 0 &&
    bestShare(
      stems,
      lines.filter((line) => line.asked && (closed || line.clinician)),
    ) >= ECHOED_QUESTION_MATCH
  );
}

/** The question openers a declarative note sentence never starts with (an unclosed question, see {@link echoedQuestion}). */
const UNCLOSED_QUESTION_OPENER = /^(?:any|how|what|why|when|where|which|do|does|did|can|could|would|should)\b/i;

/**
 * F4 (live) — "The patient confirmed Aspirin is safe with Metformin and Atorvastatin.": the DOCTOR said
 * it ("Yes, it is safe with Metformin and Atorvastatin"); the patient only asked. A "the patient
 * confirmed / reported / said …" sentence whose words a clinician's statement carries
 * ({@link ATTRIBUTION_MATCH}) better than anything the other speakers stated is written as the
 * statement, without the patient as its speaker.
 *
 * And the clinician narrated (encounter 1: "The clinician stated that they must rule out a heart
 * attack."): a note is the clinician's own record, so "The clinician stated that …" is not how it reports
 * the clinician — the statement is written ("Rule out a heart attack."). Only the speech verbs; "The
 * doctor suggested …" (a hedge) and "The clinician ordered …" (an action) are left as written.
 */
const PATIENT_ATTRIBUTION_LEAD =
  /^(?:the )?patient (?:also |then )?(?:confirmed|confirms|reported|reports|said|says|stated|states|mentioned|mentions|told|tells|explained|explains|agreed|agrees|acknowledged|acknowledges)(?: (?:the doctor|us))?(?: that)?\s+/i;
const CLINICIAN_NARRATION_LEAD =
  /^(?:the )?(?:clinician|doctor|physician|consultant) (?:also |then )?(?:stated|states|said|says|mentioned|mentions|explained|explains|noted|notes|indicated|indicates|emphasi[sz]ed|emphasi[sz]es)(?: (?:to )?the patient)?(?: that)?\s+/i;
const NARRATED_MODAL_SUBJECT =
  /^(?:they|he|she|we) (?:must|need to|needs to|will need to|have to|has to|should|will|would|plan to|plans to|are going to|is going to)\s+/i;
const ATTRIBUTION_MATCH = 0.5;

function withSpeechAttributionFollowingSpeakers(sentence: string, form: string, lines: readonly SpokenLine[]): string {
  const bullet = /^\s*(?:[-*•–—]+|\d+[.)])\s+/.exec(sentence)?.[0] ?? '';
  const body = sentence.slice(bullet.length);
  const clinicianLead = CLINICIAN_NARRATION_LEAD.exec(body);
  if (clinicianLead) {
    const rest = body.slice(clinicianLead[0].length).replace(NARRATED_MODAL_SUBJECT, '').trim();
    return rest.length > 0 && WHITESPACE.test(rest) ? `${bullet}${capitalised(rest)}` : sentence;
  }
  const patientLead = PATIENT_ATTRIBUTION_LEAD.exec(body);
  if (!patientLead || !PATIENT_ATTRIBUTION_LEAD.test(form)) return sentence;
  const rest = body.slice(patientLead[0].length).trim();
  const stems = claimStems(rest);
  if (stems.length === 0) return sentence;
  const said = bestShare(
    stems,
    lines.filter((line) => line.clinician && !line.asked),
  );
  const others = bestShare(
    stems,
    lines.filter((line) => !line.clinician && !line.asked),
  );
  return said >= ATTRIBUTION_MATCH && said > others ? `${bullet}${capitalised(rest)}` : sentence;
}

/**
 * A `revision` without a `contradiction` set aside when the same section also carries an `addition`.
 *
 * `revision` wins over `addition` only because a contradiction is the stronger claim — and without
 * one there is no claim: on a section with content the rewrite is refused anyway, and on an empty
 * section a bare revision ("None") would become the first content. Either way the addition, the
 * ordinary contribution, was discarded with it (live run: ~1.2k completion tokens stored as 94
 * characters, then every later flush refused). The addition is kept; a rewrite of a section that has
 * content is reported in `refusedKeys` so the fold still counts it. A revision with no addition
 * beside it is left alone — the fold's existing rules decide it.
 */
function withoutUnjustifiedRevisions(
  turn: ParsedTurn,
  existing: ReadonlyMap<string, string>,
): { readonly turn: ParsedTurn; readonly refusedKeys: ReadonlySet<string> } {
  const refusedKeys = new Set<string>();
  let changed = false;
  const next: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    if (section.revision === undefined || section.contradiction || section.addition === undefined) {
      next[key] = section;
      continue;
    }
    changed = true;
    next[key] = { addition: section.addition };
    const before = existing.get(key) ?? '';
    if (before.trim().length > 0 && !isNothingStatedPlaceholder(before)) refusedKeys.add(key);
  }
  return { turn: changed ? next : turn, refusedKeys };
}

// =================================================================================================
// TASK-1076 (e2e r5) — live body hygiene and verbatim transcript copies
// =================================================================================================

/**
 * Item c — markdown emphasis is not note text: `**Local Exam:**` is `Local Exam:`. Bold/italic in
 * both spellings, and a leading `#` heading marker. A list marker (`* item`) is not emphasis — an
 * emphasis opener is never followed by whitespace.
 */
function stripMarkdownEmphasis(text: string): string {
  return text
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, '$1')
    .replace(/__(?=\S)([^\n]*?\S)__/g, '$1')
    .replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\p{L}\p{N}*])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/gu, '$1');
}

/** Item d — the words that open a genuine question; any other sentence ending in `?` is a stated fact. */
const INTERROGATIVE_OPENER =
  /^(?:what|why|how|when|where|who|whom|whose|which|is|are|was|were|do|does|did|can|could|should|would|will|shall|has|have|had|may|might|any)\b/i;

/**
 * Item e — a sentence the model cut off at a drug form or title (`… noted: T.`). The abbreviation and
 * the separator before it are removed; when what is left is a lead-in with nothing after it (it ended
 * in `:`, in a function word, or is under two words) the whole sentence goes.
 */
const DANGLING_ABBREVIATION = /([\s,;:(]*)(?<![\p{L}\p{N}])(?:T|[Tt]abs?|[Cc]aps?|[Ii]nj|[Ss]y[pr]|[Dd]r)\.$/u;
const DANGLING_LEAD_IN = /(?:\b(?:to|of|with|and|or|the|a|an|by|for|from|include|includes|including|was|were|is|are)|[:\-–—])$/i;

function withoutDanglingFragment(sentence: string): string {
  const match = DANGLING_ABBREVIATION.exec(sentence);
  if (!match) return sentence;
  const rest = sentence.slice(0, match.index).trim();
  if (match[1]!.includes(':') || rest.split(/\s+/).filter(Boolean).length < 2 || DANGLING_LEAD_IN.test(rest)) return '';
  return `${rest.replace(/[\s,;:]+$/, '')}.`;
}

/**
 * TASK-1079 r15 lane V (c) — e2e r15 (encounter 1): Plan of Care read "Do not wait Understood." — the
 * patient's "Understood" run onto the doctor's sentence. A capitalised acknowledgement after a word,
 * with no punctuation between, ending the sentence, is taken off ("The patient understood." is untouched).
 */
const TRAILING_ACKNOWLEDGEMENT = /(?<=[\p{L}\p{N}%)])[ \t]+(?:Understood|Okay|OK|Ok|Alright|All right|Thank you|Thanks|Noted)[.!]*$/u;

/**
 * TASK-1092 wave-5 lane C (N-R19-4) — e2e r19 rerun, encounter 2: Presenting Complaints gained "Yes!"
 * three times — the patient's replies, copied as sentences. A sentence that is only an interjection
 * (bullet and punctuation aside) says nothing on its own; a labelled one ("Smoking: No.") is not bare.
 */
const BARE_INTERJECTION =
  /^\s*(?:[-*•–—]+\s*)?(?:yes|yeah|yep|no|nope|okay|ok|alright|all right|sure|right|fine|good|great|understood|noted|thank you|thanks|hmm+|mm+)[\s.!?,…]*$/i;

/** Items c, d, e over one contribution's text. Pure; returns the text unchanged when nothing applies. */
function cleanLiveContent(text: string): string {
  const sentences = splitSentences(stripMarkdownEmphasis(text));
  const out = sentences
    .map((sentence, index) => {
      let body = sentence.text;
      // Item d — `Allergic to penicillin?` / `allopurinol? /…`: a stated fact keeps no question mark.
      if (/\?+$/.test(body) && !INTERROGATIVE_OPENER.test(body.replace(/^\s*(?:[-*•–—]+|\d+[.)])\s+/, ''))) body = body.replace(/\?+$/, '.');
      // TASK-1079 r15 lane V (c) — "Do not wait Understood.": the other speaker's reply run onto the sentence.
      body = body.replace(TRAILING_ACKNOWLEDGEMENT, '.');
      // Item e — only at the END of the contribution, which is where the section ends.
      if (index === sentences.length - 1) body = withoutDanglingFragment(body);
      return { ...sentence, text: body };
    })
    // TASK-1092 wave-5 lane C (N-R19-4) — "Yes!" on its own: the other speaker's reply, not note text.
    .filter((sentence) => sentence.text.length > 0 && !BARE_INTERJECTION.test(sentence.text));
  return out
    .map((sentence) => `${sentence.text}${sentence.separator}`)
    .join('')
    .trim();
}

type MutableTurnSection = { -readonly [K in keyof TurnSection]: TurnSection[K] };

function cleanTurn(turn: ParsedTurn): ParsedTurn {
  const next: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    const cleaned: MutableTurnSection = { ...section };
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const text = cleanLiveContent(value);
      if (text.length > 0) cleaned[field] = text;
      else delete cleaned[field];
    }
    next[key] = cleaned;
  }
  return next;
}

/** Item b — a sentence voiced by a speaker (first or second person) rather than written as a note. */
const SPEAKER_VOICE = /\b(?:i|i'm|i've|i'll|me|my|we|we're|our|us|you|you're|your)\b/i;
/**
 * Item b / TASK-1077 item 1 — the shortest copied sentence that counts, the shortest transcript run
 * that counts toward coverage, and the share of the sentence the copied runs must cover.
 */
const TRANSCRIPT_COPY_MIN_TOKENS = 4;
const TRANSCRIPT_COPY_MIN_RUN = 3;
const TRANSCRIPT_COPY_COVERAGE = 0.7;

/**
 * How many of `sentence`'s tokens lie inside a run of at least {@link TRANSCRIPT_COPY_MIN_RUN}
 * consecutive tokens that also occurs consecutively in `transcript`. TASK-1077 item 1: the UNION of
 * such runs, not the single longest one — e2e r6 L2 ran two utterances into one sentence and wrote
 * "1000" where the doctor said "one thousand", so no single run reached 70 % of it.
 */
function copiedTokenCount(sentence: readonly string[], transcript: readonly string[]): number {
  const covered = new Array<boolean>(sentence.length).fill(false);
  let previous = new Array<number>(transcript.length + 1).fill(0);
  for (const [index, token] of sentence.entries()) {
    const current = new Array<number>(transcript.length + 1).fill(0);
    let best = 0;
    for (let at = 0; at < transcript.length; at += 1) {
      if (transcript[at] !== token) continue;
      current[at + 1] = previous[at]! + 1;
      if (current[at + 1]! > best) best = current[at + 1]!;
    }
    if (best >= TRANSCRIPT_COPY_MIN_RUN) for (let back = 0; back < best; back += 1) covered[index - back] = true;
    previous = current;
  }
  return covered.filter(Boolean).length;
}

/**
 * TASK-1077 item 1 — conversational words that open an utterance ("Yes, review in four weeks …") or
 * sit between two run-together utterances ("… which is normal That is a relief The tightness …").
 * Taken off a COPIED sentence only; `no`, `so`, `well`, `right`, `good` count only when punctuation closes
 * them, so "No chest pain" and "So far …" are never touched.
 */
const CONVERSATIONAL_LEAD =
  /^(?:(?:(?:yes|yeah|okay|ok|alright|all right)\b|(?:that is|that's) (?:a relief|good|great)\b|thank you\b|thanks\b|(?:no|so|well|right|good|great|fine|sure)(?=[,.!]))[\s,.!;:–—-]*)+/i;
const CONVERSATIONAL_INNER = /[\s,;:]+(?:(?:that is|that's) a relief|thank you|thanks|okay|alright)(?=[\s,.!;:]|$)[\s,.!;:]*/gi;

function capitalised(text: string): string {
  return text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
}

/** TASK-1078 V-1 — what `withoutTranscriptCopies` needs to restate an order rather than drop it. */
interface OrderRestatementContext {
  readonly compiled: CompiledDocumentTemplate;
  readonly existing: ReadonlyMap<string, string>;
}

/**
 * TASK-1078 V-1 — the doctor's own orders, in the first person. Stems, matched at a word start: the
 * verb that follows `I am` / `I will` / `we have` … when the doctor changes or orders something.
 * A lexicon of the rule, not a setting.
 */
const CLINICIAN_ACTION =
  '(?:increas|decreas|reduc|lower|rais|start|stop|discontinu|continu|prescrib|add|switch|chang|send|order|refer|book|schedul|arrang|giv|recommend|advis|taper|titrat|repeat|hold|admit)';
const FIRST_PERSON_ORDER = new RegExp(
  `\\b(?:i am|i'm|we are|we're|i will|i'll|we will|we'll|i have|i've|we have|we've)\\s+(?:(?:also|now|just|going to)\\s+)*(?=${CLINICIAN_ACTION}[a-z]*\\b)`,
  'i',
);
const ORDER_CONJUNCTION_BEFORE = /[\s,;]*\b(?:so|and|but|now|then)\s*$/i;

/**
 * TASK-1078 V-1 — a speaker-voiced copy that carries an ORDER, restated in note voice; `null` when it
 * carries none. e2e r7 (L2 enc 2, L3 B): the doctor's "Your sugars are high, so I am increasing
 * Metformin to 1000mg twice daily I am also starting amlodipine 5mg …" was the only place a small model
 * wrote the plan, and the copy guard dropped it every flush — the medication changes never reached the
 * live note. The order is the clinical content; only the voice was wrong:
 *  - `I am (also) <verb>ing` / `I will <verb>` / `we have <verb>ed` is taken off, with a conjunction
 *    that led into it (`…, so I am increasing` → `…, increasing`); one in the middle of run-together
 *    utterances starts a new sentence;
 *  - `you` is the patient, and `your` is dropped (`Your sugars are high` → `Sugars are high`).
 * Whatever still speaks (`me`, `my`, `we`) makes the caller drop it, as before.
 */
function inNoteVoice(text: string): string | null {
  if (!FIRST_PERSON_ORDER.test(text)) return null;
  let out = text;
  for (let match = FIRST_PERSON_ORDER.exec(out); match; match = FIRST_PERSON_ORDER.exec(out)) {
    const before = out.slice(0, match.index);
    const after = out.slice(match.index + match[0].length);
    if (before.trim().length === 0) out = capitalised(after);
    else if (ORDER_CONJUNCTION_BEFORE.test(before)) out = `${before.replace(ORDER_CONJUNCTION_BEFORE, '')}, ${after}`;
    else if (/[,;:]\s*$/.test(before)) out = `${before.trimEnd()} ${after}`;
    else out = `${before.trimEnd().replace(/[.!?]*$/, '')}. ${capitalised(after)}`;
  }
  out = out
    .replace(/\byour\s+/gi, '')
    .replace(/\byou\b/gi, 'the patient')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return out.length > 0 ? capitalised(out) : null;
}

/**
 * TASK-1078 V-1 — the restated order is already in `ownWords` (the section's text, the field's other
 * sentences): the drug or test it acts on (the first distinctive word after the order verb) is named
 * there with every number the order states. A changed dose is a new order and is kept.
 */
function orderAlreadyWritten(restated: string, ownWords: string): boolean {
  const verb = new RegExp(`\\b${CLINICIAN_ACTION}[a-z]*\\b`, 'i').exec(restated);
  if (!verb) return false;
  const object = contentTokens(restated.slice(verb.index + verb[0].length)).find(
    (token) => !NUMBER_TOKEN.test(token) && !GROUNDING_GENERIC.has(token) && token !== 'patient',
  );
  if (!object) return false;
  const held = new Set(contentTokens(ownWords));
  if (!held.has(object)) return false;
  return contentTokens(restated)
    .filter((token) => NUMBER_TOKEN.test(token))
    .every((token) => held.has(token));
}

/**
 * Item b — e2e r5 L2: the live Plan of Care / Treatment History / Investigations carried utterances
 * copied word for word ("Your sugars are high, so I am increasing metformin …"). A sentence is a
 * transcript COPY when runs of the transcript's words ({@link copiedTokenCount}) cover at least
 * {@link TRANSCRIPT_COPY_COVERAGE} of it (and it has {@link TRANSCRIPT_COPY_MIN_TOKENS} words or more).
 *
 * A copy is then treated by its voice:
 *  - its conversational words are taken off (TASK-1077 item 1 — "That is a relief", a leading "Yes,"),
 *    which may split it into the utterances it ran together;
 *  - a part in a speaker's voice (`I`, `my`, `you`, `your` …) is dropped — the note restates, it never
 *    quotes;
 *  - a part in the third person ("The tightness is a bit better today.") is kept: that is note text.
 * A clinical sentence that shares the transcript's words without copying it ("ECG normal; troponin 12")
 * is never a copy.
 */
function withoutTranscriptCopies(
  turn: ParsedTurn,
  transcript: string,
  orders?: OrderRestatementContext,
): { readonly turn: ParsedTurn; readonly dropped: number } {
  const transcriptTokens = transcript.toLowerCase().match(MATCH_TOKEN) ?? [];
  if (transcriptTokens.length < TRANSCRIPT_COPY_MIN_TOKENS) return { turn, dropped: 0 };
  let dropped = 0;
  let rewritten = false;
  const isCopy = (sentence: string): boolean => {
    const tokens = sentence.toLowerCase().match(MATCH_TOKEN) ?? [];
    if (tokens.length < TRANSCRIPT_COPY_MIN_TOKENS) return false;
    return copiedTokenCount(tokens, transcriptTokens) >= Math.ceil(tokens.length * TRANSCRIPT_COPY_COVERAGE);
  };
  /**
   * The sentence's note-worthy parts, or the sentence itself when it is not a copy. `restate` is the
   * TASK-1078 V-1 rule: a speaker-voiced copy that carries the doctor's ORDER is restated in note voice
   * (`inNoteVoice`) instead of dropped, unless the field already says the same order in its own words.
   */
  const notePartsOf = (sentence: string, restate?: (part: string) => string | null): string[] => {
    if (!isCopy(sentence)) return [sentence];
    const unvoiced = sentence
      .replace(CONVERSATIONAL_LEAD, '')
      .replace(CONVERSATIONAL_INNER, '. ')
      .replace(/\.\s*\./g, '.')
      .trim();
    const parts = unvoiced === sentence ? [sentence] : splitSentences(unvoiced).map((part) => capitalised(part.text));
    return parts.flatMap((part) => {
      if (part.length === 0) return [];
      if (!(SPEAKER_VOICE.test(part) && isCopy(part))) return [part];
      const restated = restate?.(part);
      return restated ? [restated] : [];
    });
  };
  const titles = new Map(orders?.compiled.checklist.map((entry) => [entry.key, entry.title]) ?? []);
  const next: Record<string, TurnSection> = {};
  for (const [key, section] of Object.entries(turn)) {
    const kept: MutableTurnSection = { ...section };
    // Today's orders are never restated into a HISTORY section (Treatment History, previous plan).
    const restatable = orders !== undefined && !HISTORY_WORDS.test(sectionWords(key, titles.get(key) ?? key));
    for (const field of ['addition', 'revision'] as const) {
      const value = section[field];
      if (value === undefined) continue;
      const sentences = splitSentences(value);
      // What the section already says, and what this field says outside its copies: an order already
      // written there in the note's own words is not restated a second time.
      const ownWords = [
        orders?.existing.get(key) ?? '',
        ...sentences.filter((sentence) => !isCopy(sentence.text)).map((sentence) => sentence.text),
      ].join('\n');
      const restate = restatable
        ? (part: string): string | null => {
            const restated = inNoteVoice(part);
            if (!restated || SPEAKER_VOICE.test(restated)) return null;
            return orderAlreadyWritten(restated, ownWords) ? null : restated;
          }
        : undefined;
      let changed = false;
      const survivors = sentences.flatMap((sentence) => {
        const parts = notePartsOf(sentence.text, restate);
        if (parts.length === 1 && parts[0] === sentence.text) return [`${sentence.text}${sentence.separator}`];
        changed = true;
        if (parts.length === 0) dropped += 1;
        return parts.length > 0 ? [`${parts.join(' ')}${sentence.separator || ' '}`] : [];
      });
      if (!changed) continue;
      rewritten = true;
      const text = survivors.join('').trim();
      if (text.length > 0) kept[field] = text;
      else delete kept[field];
    }
    next[key] = kept;
  }
  return { turn: rewritten ? next : turn, dropped };
}

/**
 * Fold a turn onto the prior note.
 *
 * Returns the note after the turn, the per-section writes it implies, and anything refused. The
 * caller persists the writes and publishes the sections; nothing here touches the store or the
 * wire, which is what makes the rules above testable without a database.
 */
export function applyTurn(
  prior: readonly LiveSummarySectionDto[],
  rawTurn: ParsedTurn,
  compiled: CompiledDocumentTemplate,
  grounding?: TurnGrounding,
): AppliedTurn {
  const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
  const existing = priorByKey(prior, compiled);
  // TASK-1022 — placeholders out first (a caller may build a turn without `parseTurnJson`), then
  // same-turn repeats routed to one section. Both are pure rewrites of the TURN; the fold below is
  // unchanged apart from the placeholder-only cleanup.
  // TASK-1076 items c/d/e — body hygiene first (markdown, `?` on a fact, a dangling `T.`), then
  // item b — sentences copied verbatim from the transcript, when the caller supplied it.
  const copies = grounding ? withoutTranscriptCopies(cleanTurn(rawTurn), grounding.transcript, { compiled, existing }) : undefined;
  const nonAnswers = withoutNonAnswers(withoutPlaceholders(copies?.turn ?? cleanTurn(rawTurn)), compiled, grounding?.transcript, existing);
  // TASK-1092 wave-6 lane B (e2e r20) — a symptom the patient denied, or a dose a later order changed, is
  // corrected: in this turn's text, and in the stored text the fold writes onto (see `fold`).
  const corrector = grounding ? statementCorrector(grounding) : undefined;
  const corrected = (turn: ParsedTurn): ParsedTurn => {
    if (!corrector) return turn;
    let changed = false;
    const next: Record<string, TurnSection> = {};
    for (const [key, section] of Object.entries(turn)) {
      const held = [existing.get(key) ?? '', section.addition ?? '', section.revision ?? ''].join('\n');
      const addition = section.addition === undefined ? undefined : withCorrectedStatements(section.addition, corrector, held);
      const revision = section.revision === undefined ? undefined : withCorrectedStatements(section.revision, corrector, held);
      if (addition !== section.addition || revision !== section.revision) changed = true;
      next[key] = { ...section, ...(addition === undefined ? {} : { addition }), ...(revision === undefined ? {} : { revision }) };
    }
    return changed ? next : turn;
  };
  const justified = withoutUnjustifiedRevisions(
    // TASK-1079 r17 lane L (f) — a clinician's question narrated as the patient's is no note text.
    // TASK-1092 lane N2 (F9 b, f, g) — nor a consent, a question, or a dose the consultation never stated as such.
    grounding ? corrected(withoutUnspokenNarration(withoutClinicianQuestionsNarratedAsPatients(nonAnswers, grounding), grounding)) : nonAnswers,
    existing,
  );
  // TASK-1074 item 4 — then repeats routed to their home section (owner decision 2026-10-18).
  const routed = routeRepeatsToHome(routeSameTurnRepeats(justified.turn, compiled, existing), compiled, existing);
  // TASK-1022 (D-GROUND) — then the grounding guard, AFTER routing, because it judges the section a
  // sentence finally lands in. Only when the caller supplied what the turn may be grounded in.
  const referenceGrounded = grounding ? withoutReferenceOnly(routed, compiled, grounding) : undefined;
  // TASK-1075 items 1 + 4 — then today's readings only in an examination section, and the spoken
  // allergies in the allergy section. Both need what the encounter said, so both need grounding.
  const examReadings = grounding && referenceGrounded ? withTodaysExamReadings(referenceGrounded.turn, compiled, grounding) : undefined;
  // TASK-1079 r13 lane V (b, d) — today's readings unmarked, the visit's measured set written once.
  const examGrounded =
    grounding && examReadings
      ? { ...examReadings, turn: withMeasuredVitalsInExam(examReadings.turn, rawTurn, compiled, existing, grounding) }
      : undefined;
  const grounded =
    grounding && referenceGrounded && examGrounded
      ? {
          // TASK-1077 item 3 — and what only the clinic record says is labelled as the clinic record.
          // TASK-1079 r13 lane V (c, f) — and the clinic record stands in the history section, not in today's plan / results.
          // TASK-1079 r15 lane V (b) — and it stands there once, not again in the other sections. The
          // spoken allergies are added after, so today's allergy line is never read as part of a record run.
          turn: withStatedAllergies(
            withClinicRecordOnceInHome(
              withClinicRecordsInHistory(withClinicRecordLabels(examGrounded.turn, grounding, compiled), compiled, existing),
              compiled,
              existing,
            ),
            compiled,
            existing,
            grounding.transcript,
          ),
          dropped: referenceGrounded.dropped + examGrounded.dropped,
        }
      : undefined;
  // TASK-1079 r9 lane V (a) — then a "no plan" negative beside a stated plan, which needs the transcript.
  const planGuarded = grounding ? withStatedPlanOverNegatives(grounded?.turn ?? routed, compiled, existing, grounding.transcript) : undefined;
  // TASK-1079 r14 lane V (a) — a companion's report about the patient leaves Family History (needs the transcript).
  const familyGuarded = grounding
    ? withPatientSymptomsOutOfFamilyHistory(planGuarded?.turn ?? grounded?.turn ?? routed, compiled, existing, grounding.transcript)
    : undefined;
  // TASK-1079 r15 lane V (c) — the stated orders in a plan the turn wrote without one.
  const ordersGuarded = grounding
    ? withStatedOrdersInPlan(familyGuarded ?? planGuarded?.turn ?? grounded?.turn ?? routed, compiled, existing, grounding)
    : undefined;
  // TASK-1079 r13 lane V (e) — each live sentence in its best section only; r14 lane V (d) — and
  // safety-net advice in the plan; r15 lane V (d) — and a result once, in the results.
  // TASK-1079 r17 lane L (b, e) — and advice the plan carries is not written again under education.
  const wholeNetted = withEducationRepeatsOutOfPlan(
    withSafetyNetInPlan(
      withSentencesInBestSection(
        withResultsOnceInResults(
          withoutInvestigationsInExam(ordersGuarded ?? familyGuarded ?? planGuarded?.turn ?? grounded?.turn ?? routed, compiled),
          compiled,
          existing,
        ),
        compiled,
        existing,
      ),
      compiled,
      existing,
    ),
    compiled,
    existing,
  );
  // TASK-1092 lane W3C (F9) — last: a safety-net lead the turn still carries without its destination clause is written whole.
  // TASK-1092 wave-6 lane B (e2e r20) — and a fragment of a safety net the note carries is not written alone.
  const turn = grounding
    ? withoutOrphanSafetyNetFragments(withWholeSafetyNet(wholeNetted, compiled, existing, grounding), compiled, existing)
    : wholeNetted;

  // TASK-1092 wave-5 lane C (N8/F9) — the fold, as a function of the turn: run once, and once more when
  // the stated-orders coverage finds what the folded note still lacks (see `withCoverageTopUp`).
  const fold = (folding: ParsedTurn) => {
    const sections: LiveSummarySectionDto[] = [];
    const writes: TurnSectionWrite[] = [];
    const refusals: TurnRefusal[] = [];
    let droppedSentenceCount = 0;

    // TASK-1001 (wave 2) — what every section holds AT THIS POINT of the fold, for the cross-section
    // flag: its stored text until the fold reaches it, its post-turn text from then on. A write is
    // therefore compared against every other section's stored text AND against what this turn wrote
    // EARLIER in template order — so a paragraph written into two sections in one turn is flagged on
    // the LATER one only, pointing at the earlier one, and never on both.
    const current = new Map(existing);
    const formCache = new Map<string, MatchForm[]>();
    const referencesFor = (sectionKey: string): SectionReference[] =>
      compiled.sectionKeys
        .filter((key) => key !== sectionKey)
        .map((key) => {
          let forms = formCache.get(key);
          if (!forms) {
            forms = splitSentences(current.get(key) ?? '').map((sentence) => matchForm(sentence.text));
            formCache.set(key, forms);
          }
          return { sectionKey: key, title: titles.get(key) ?? key, forms };
        });
    let crossSectionDuplicateCount = 0;
    /**
     * Attach the flag to a write that APPENDS or FIRST writes a section. It returns the SAME write
     * when nothing is flagged, and otherwise the same write plus `duplicates` — `content` is never
     * read for anything but the comparison, so the write is byte-for-byte what it was without it.
     */
    const flagged = (write: TurnSectionWrite): TurnSectionWrite => {
      const duplicates = crossSectionDuplicates(write.content, referencesFor(write.sectionKey));
      crossSectionDuplicateCount += duplicates.length;
      return duplicates.length > 0 ? { ...write, duplicates } : write;
    };

    for (const [idx, sectionKey] of compiled.sectionKeys.entries()) {
      const title = titles.get(sectionKey) ?? sectionKey;
      const before = existing.get(sectionKey) ?? '';
      const contribution = folding[sectionKey];
      let after = before;
      // TASK-1022 — a body that is ONLY an older turn's "nothing stated" placeholder is not content:
      // real text REPLACES it (a deterministic cleanup, not a model revision, so no contradiction is
      // needed) instead of being appended beside it. A clinician-confirmed body is still protected —
      // the store refuses a machine `replace` on it.
      // TASK-1079 r9 lane V (a) — likewise a stored "no plan" negative the stated plan replaces.
      const placeholderOnly = isNothingStatedPlaceholder(before) || planGuarded?.cleanedBases.get(sectionKey) === '';
      // TASK-1079 r14 lane V (b, c) — deterministic cleanups of the STORED text: a "no plan" negative
      // beside a plan, and a labelled "Not discussed" line beside a real statement. Like the placeholder
      // above, the cleaned body is then written with `replace`.
      // TASK-1092 lane W3C (F9) — and a "None stated" the note's other sections contradict by listing them.
      const elsewhere = compiled.sectionKeys
        .filter((key) => key !== sectionKey)
        .flatMap((key) => [existing.get(key) ?? '', folding[key]?.addition ?? '', folding[key]?.revision ?? '']);
      const stored = planGuarded?.cleanedBases.get(sectionKey) ?? before;
      const base = placeholderOnly
        ? ''
        : withoutSupersededLabelledPlaceholders(
            corrector ? withCorrectedStatements(stored, corrector) : stored,
            [contribution?.addition ?? '', contribution?.revision ?? ''],
            elsewhere,
          );
      const rewritesBase = !placeholderOnly && base !== before;
      // A revision set aside before the fold (no contradiction, an addition beside it) is still a
      // refusal of the rewrite it asked for; the addition then folds below as the ordinary case.
      if (justified.refusedKeys.has(sectionKey)) refusals.push({ sectionKey, reason: 'revision-without-contradiction' });

      // `revision` wins over `addition` when a turn supplies both: a contradiction is the stronger
      // claim about the same text, and applying the append too would re-add content the revision has
      // just reworded.
      if (contribution?.revision !== undefined) {
        const hadContent = base.trim().length > 0;
        if (!hadContent) {
          // Nothing to contradict — on an empty section a "revision" is just the first content.
          // TASK-1074 item 4 — with its own verbatim repeats collapsed, like any addition.
          const collapsed = withoutSentencesAlreadyPresent('', withoutSupersededLabelledPlaceholders(contribution.revision.trim(), []));
          droppedSentenceCount += collapsed.dropped;
          after = collapsed.text;
          writes.push(flagged({ sectionKey, title, idx, mode: 'replace', content: after }));
        } else if (contribution.contradiction) {
          // TASK-1077 item 2 — a justified rewrite still carries each sentence once.
          const collapsed = withoutSentencesAlreadyPresent('', withoutSupersededLabelledPlaceholders(contribution.revision.trim(), []));
          droppedSentenceCount += collapsed.dropped;
          after = collapsed.text;
          writes.push({ sectionKey, title, idx, mode: 'replace', content: after, contradiction: { reason: contribution.contradiction } });
        } else {
          // THE GUARD. The prior text stands and the rewrite is dropped — an unjustified replace is
          // the defect this contract exists to prevent.
          refusals.push({ sectionKey, reason: 'revision-without-contradiction' });
          // TASK-1078 V-1 — but a guard never freezes the note: the sentences the refused rewrite ADDS
          // to the text it kept, and an addition beside it, still append like any addition.
          const salvage = [newSentencesOfRefusedRewrite(base, contribution.revision), contribution.addition?.trim() ?? '']
            .filter((text) => text.length > 0)
            .join(' ');
          if (salvage.length > 0) {
            const novel = withoutSentencesAlreadyPresent(base, salvage);
            droppedSentenceCount += novel.dropped;
            if (novel.text.length > 0) {
              after = `${base.trim()}\n\n${novel.text}`;
              writes.push(flagged({ sectionKey, title, idx, mode: rewritesBase ? 'replace' : 'append', content: rewritesBase ? after : novel.text }));
            }
          }
        }
      } else if (contribution?.addition) {
        // TASK-1079 r14 lane V (b) — a labelled "Not discussed" line beside the section's real statement is not added.
        const addition = withoutSupersededLabelledPlaceholders(contribution.addition.trim(), [base], elsewhere);
        // A model restating something it already wrote must not duplicate it. Checked on the stored
        // text rather than trusted from the instruction, because "never repeat" is advice and this
        // is the only place it can be enforced. TASK-1001: per SENTENCE, because a restatement that
        // merges, respaces or reorders what is already written is not a substring of it.
        if (addition.length > 0) {
          const novel = withoutSentencesAlreadyPresent(base, addition);
          droppedSentenceCount += novel.dropped;

          if (novel.text.length > 0) {
            after = base.trim().length > 0 ? `${base.trim()}\n\n${novel.text}` : novel.text;
            writes.push(
              flagged({
                sectionKey,
                title,
                idx,
                mode: placeholderOnly || rewritesBase ? 'replace' : 'append',
                content: rewritesBase ? after : novel.text,
              }),
            );
          } else if (!rewritesBase) {
            // Nothing in the addition was new. No write at all — the section is byte-stable — and the
            // refusal is what makes the pressure countable instead of invisible.
            refusals.push({ sectionKey, reason: 'addition-already-present' });
          }
        }
      }

      // TASK-1079 r14 lane V (b, c) — a cleanup of the stored text the contribution did not otherwise
      // write (nothing new in it, or no contribution at all) is still written, as the cleaned body.
      if (rewritesBase && after === before && base.trim().length > 0 && !writes.some((write) => write.sectionKey === sectionKey)) {
        after = base.trim();
        writes.push(flagged({ sectionKey, title, idx, mode: 'replace', content: after }));
      }

      sections.push({ title, content: after });
      if (after !== before) {
        current.set(sectionKey, after);
        formCache.delete(sectionKey);
      }
    }
    return { sections, writes, refusals, droppedSentenceCount, crossSectionDuplicateCount };
  };

  const first = fold(turn);
  // TASK-1092 wave-5 lane C (N8/F9) — the coverage judged against the note the fold actually left.
  const topped = grounding ? withCoverageTopUp(turn, first.sections, compiled, grounding) : undefined;
  const folded = topped ? fold(topped) : first;

  return {
    ...folded,
    ...(grounded ? { ungroundedSentenceCount: grounded.dropped } : {}),
    ...(copies ? { transcriptCopySentenceCount: copies.dropped } : {}),
  };
}
