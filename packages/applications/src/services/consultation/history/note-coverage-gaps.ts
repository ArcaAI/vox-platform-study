import {
  coverageResultV1Schema,
  type CoverageResultV1,
  type NOTE_COVERAGE_STATUSES,
  type NotePromptSources,
} from '../note-composition/note-plan.types';
import { splitHeadedNote } from '../summary/final-note-sections';
import { TEMPLATE_MISMATCH_DETAIL } from '../summary/note-template-conformance';
import type { FactLedgerV1 } from '../fact-ledger/fact-ledger.schema';
import { unstatedFacts } from './note-unstated-facts';

/**
 * A generated note's coverage gaps, shaped for the clinician or administrator reviewing it.
 *
 * The harness stores the gaps as `hope.note_coverage.v1` (encrypted on `SummaryMeta`). A reviewer
 * needs two things the stored shape does not say directly: which gaps touch patient safety, and
 * where in the note each one sits. Both are derived here, deterministically, from what the gap
 * already carries — never from a model:
 *
 *  - a `missing_fact` gap names the ledger fact's KIND at the start of its detail
 *    (`allergy fact is not stated …`), the harness's own wording;
 *  - an `ungrounded` gap names the check that raised it (an allergy agent, a dosed drug, an
 *    earlier dose stated as current, a BP or pulse reading);
 *  - a `number_mismatch` gap names the value's unit; a vital-sign unit is a vital, a dose unit a
 *    medication; otherwise, like an `unresolved_citation`, the section it sits in decides;
 *  - an `unresolved_citation` that names no source label at all (a block's name, "[Pre-Summary of
 *    Medical History]") cites nothing that could mislead about a drug, an allergy or a vital: `other`.
 *
 * Allergy, medication and vital gaps are safety-critical: a wrong one is the error a reviewer must
 * not sign past. So is an `ungrounded` gap saying a section repeated the repair instructions as note
 * text (category `other`): the facts those instructions asked for were never written — and, since
 * TASK-1069 P-5, one saying a section could not be generated (its group failed; the note carries a
 * placeholder line there and the section is to be regenerated). TASK-1092 lane DT: so is a
 * `template_conformance` gap saying the note was written against another Document template. So is what
 * a guard removed or kept with a question: another person's illness, a refused drug, a denied finding.
 */

export const COVERAGE_GAP_CATEGORIES = ['allergy', 'medication', 'vital', 'other'] as const;
export type CoverageGapCategory = (typeof COVERAGE_GAP_CATEGORIES)[number];

type StoredGap = CoverageResultV1['gaps'][number];

/** `complete` | `gaps` | `unchecked` — the stored report's own status. */
export type NoteCoverageStatus = (typeof NOTE_COVERAGE_STATUSES)[number];

export interface NoteCoverageGap {
  kind: string;
  category: CoverageGapCategory;
  safetyCritical: boolean;
  sectionKey: string | null;
  sectionTitle: string | null;
  /** The harness's own sentence, verbatim. PHI. */
  detail: string;
  /** The source label the gap names (`S7`, `S7 E1`), when it names one. */
  source: string | null;
}

export interface NoteCoverageGaps {
  noteId: string;
  consultationId: string;
  encounterSeq: number | null;
  available: boolean;
  /** The stored report's status; `null` when no report was stored. `unchecked` = the check did not run (or ran before the final transcript). */
  status: NoteCoverageStatus | null;
  reviewRequired: boolean;
  counts: { total: number; safetyCritical: number };
  gaps: NoteCoverageGap[];
  /** What the note's prompt held. `null` when no report was stored, or it was stored before BUG-440. Ids and counts only. */
  promptSources: NotePromptSources | null;
}

const FACT_KIND_CATEGORY: Readonly<Record<string, CoverageGapCategory>> = {
  allergy: 'allergy',
  medication: 'medication',
  dose_change: 'medication',
  vital: 'vital',
};

/** The fact kind a `missing_fact` detail opens with. */
const MISSING_FACT_KIND = /^([a-z_]+) fact is not stated/;
const UNGROUNDED_ALLERGY = /\bstates an allergy to\b/;
const UNGROUNDED_VITAL = /\bstates (?:BP|pulse) /;
const UNGROUNDED_DOSE = /\bwith a dose\b/;
/** `<Title> states metformin 500 mg as current; this visit changed it to 1000 mg [S56 E3].` */
const UNGROUNDED_STALE_DOSE = /\bas current; this visit changed it to\b/;
/** TASK-1119 — `<Title> states glimepiride as current; an earlier record stopped it on 2026-07-14, …` (`medication_status_guard.py`). */
const UNGROUNDED_STOPPED_DRUG = /\ban earlier record (?:stopped it on|\([^)]*\) planned to stop it)\b/;
/** `<Title> repeated the repair instructions as note text; they were removed from the note.` */
const UNGROUNDED_DIRECTIVE_LEAK = /\brepeated the repair instructions as note text\b/;
/** TASK-1069 P-5 — `<Title> could not be generated: its section group failed after a retry. …` */
const UNGROUNDED_NOT_GENERATED = /\bcould not be generated: its section group failed\b/;
/** TASK-1121 — `third_party.py`, what it removed or kept: another person's illness, or a drug a line refused to record. */
const UNGROUNDED_THIRD_PARTY = /\b(?:another person|refused to record)\b/;
/** TASK-1122 — `denial_polarity.py`: a finding the transcript answers no, or read off a spoken list with no answer. */
const UNGROUNDED_DENIED_FINDING = /\bas present, but\b|\bfrom a spoken list with no answer\b/;
/** `<value> <unit> in <Title> is not supported …` */
const NUMBER_UNIT = /^\S+ (\S+) in /;
const VITAL_UNITS: ReadonlySet<string> = new Set(['mmhg', 'bpm', '°c', '°f']);
const NAMED_VITAL_SOURCE = /;\s*\S+ states (?:SpO2|SPO2|HR|BP|RR|Temp|pulse|blood pressure)\b/i;
const DOSE_UNITS: ReadonlySet<string> = new Set(['mcg', 'µg', 'μg', 'ug', 'mg', 'g', 'ml', 'iu']);
const CITATION_SOURCE = /^Citation (.+?) in /;
/** A source label as the harness writes one: a segment, result or upload (`S7`, `R1`, `A2`) or a ledger fact (`E1-F4`). */
const SOURCE_LABEL = /(?<![\w-])(?:[SAR]\d+|E\d+-F\d+)(?![\w-])/;
const UNGROUNDED_SOURCE = /, but ([SAR]\d+(?: E\d+)?)/;

function categoryOfSection(sectionKey: string | undefined): CoverageGapCategory {
  const key = (sectionKey ?? '').toLowerCase();
  if (/vital/.test(key)) return 'vital';
  // "medication", never "medical" (past_medical_history is not a medication section).
  if (/medication|medicine|drug|prescri/.test(key)) return 'medication';
  if (/allerg/.test(key)) return 'allergy';
  return 'other';
}

/** Which safety category a stored gap touches; `other` when none. */
export function categorizeCoverageGap(gap: Pick<StoredGap, 'kind' | 'detail' | 'sectionKey'>): CoverageGapCategory {
  switch (gap.kind) {
    case 'missing_fact': {
      const kind = MISSING_FACT_KIND.exec(gap.detail)?.[1];
      return (kind && FACT_KIND_CATEGORY[kind]) || 'other';
    }
    case 'ungrounded':
      if (UNGROUNDED_ALLERGY.test(gap.detail)) return 'allergy';
      if (UNGROUNDED_STALE_DOSE.test(gap.detail)) return 'medication';
      if (UNGROUNDED_STOPPED_DRUG.test(gap.detail)) return 'medication';
      if (UNGROUNDED_VITAL.test(gap.detail)) return 'vital';
      if (UNGROUNDED_DOSE.test(gap.detail)) return 'medication';
      return categoryOfSection(gap.sectionKey);
    case 'number_mismatch': {
      const unit = NUMBER_UNIT.exec(gap.detail)?.[1]?.toLowerCase();
      if (unit && VITAL_UNITS.has(unit)) return 'vital';
      // The harness names what the cited source states ("…; R1 states SpO2 98 %.").
      if (NAMED_VITAL_SOURCE.test(gap.detail)) return 'vital';
      if (unit && DOSE_UNITS.has(unit)) return 'medication';
      const bySection = categoryOfSection(gap.sectionKey);
      // A lab value (mmol/l, g/dl) in a medications section is not a dose.
      return bySection === 'vital' || !unit || unit === '%' ? bySection : 'other';
    }
    case 'implausible_vital':
      return 'vital';
    case 'unresolved_citation': {
      const cited = CITATION_SOURCE.exec(gap.detail)?.[1];
      return cited && SOURCE_LABEL.test(cited) ? categoryOfSection(gap.sectionKey) : 'other';
    }
    default:
      return 'other';
  }
}

function sourceOf(gap: StoredGap): string | null {
  if (gap.kind === 'unresolved_citation') return CITATION_SOURCE.exec(gap.detail)?.[1] ?? null;
  if (gap.kind === 'ungrounded') return UNGROUNDED_SOURCE.exec(gap.detail)?.[1] ?? null;
  return null;
}

function squash(key: string): string {
  return key.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** `follow_up` → `Follow up`. */
function titleFromKey(key: string): string {
  const spaced = key.replace(/[_-]+/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

/** The note's headings in order, keyed by their squashed title. */
function noteHeadings(content: string | null): Map<string, { title: string; index: number }> {
  const out = new Map<string, { title: string; index: number }>();
  if (!content) return out;
  splitHeadedNote(content).forEach((span, index) => {
    const key = squash(span.title);
    if (!out.has(key)) out.set(key, { title: span.title, index });
  });
  return out;
}

export function buildNoteCoverageGaps(input: {
  noteId: string;
  consultationId: string;
  encounterSeq: number | null;
  report: unknown;
  noteContent: string | null;
  /** BUG-068 — the note's encounter's ledger, for the warn-only `unstated_fact` gaps. */
  ledger?: FactLedgerV1 | null;
}): NoteCoverageGaps {
  const head = { noteId: input.noteId, consultationId: input.consultationId, encounterSeq: input.encounterSeq };
  const parsed = input.report == null ? null : coverageResultV1Schema.safeParse(input.report);
  if (!parsed?.success) {
    return { ...head, available: false, status: null, reviewRequired: false, counts: { total: 0, safetyCritical: 0 }, gaps: [], promptSources: null };
  }

  const headings = noteHeadings(input.noteContent);
  const unplaced = Number.MAX_SAFE_INTEGER;
  const ranked = parsed.data.gaps.map((gap, position) => {
    const category = categorizeCoverageGap(gap);
    const heading = gap.sectionKey ? headings.get(squash(gap.sectionKey)) : undefined;
    const mapped: NoteCoverageGap = {
      kind: gap.kind,
      category,
      safetyCritical:
        category !== 'other' ||
        (gap.kind === 'ungrounded' &&
          (UNGROUNDED_DIRECTIVE_LEAK.test(gap.detail) ||
            UNGROUNDED_NOT_GENERATED.test(gap.detail) ||
            UNGROUNDED_THIRD_PARTY.test(gap.detail) ||
            UNGROUNDED_DENIED_FINDING.test(gap.detail))) ||
        // TASK-1092 lane DT — written against another template: any section may hold the wrong content.
        (gap.kind === 'template_conformance' && TEMPLATE_MISMATCH_DETAIL.test(gap.detail)),
      sectionKey: gap.sectionKey ?? null,
      sectionTitle: gap.sectionKey ? (heading?.title ?? titleFromKey(gap.sectionKey)) : null,
      detail: gap.detail,
      source: sourceOf(gap),
    };
    // A section the note does not carry sorts after the note's own, a gap with no section last.
    const order = heading ? heading.index : gap.sectionKey ? unplaced - 1 : unplaced;
    return { mapped, order, position };
  });
  ranked.sort((a, b) => Number(b.mapped.safetyCritical) - Number(a.mapped.safetyCritical) || a.order - b.order || a.position - b.position);
  const unstated: NoteCoverageGap[] =
    input.ledger && input.noteContent
      ? unstatedFacts(input.ledger, input.noteContent).map((fact) => ({
          kind: 'unstated_fact',
          category: 'other',
          safetyCritical: false,
          sectionKey: null,
          sectionTitle: null,
          detail: `${fact.kind} may not be in the note: ${fact.statement}`,
          source: null,
        }))
      : [];
  const gaps = [...ranked.map((entry) => entry.mapped), ...unstated];
  return {
    ...head,
    available: true,
    status: parsed.data.status,
    reviewRequired: parsed.data.status === 'gaps',
    counts: { total: gaps.length, safetyCritical: gaps.filter((gap) => gap.safetyCritical).length },
    gaps,
    promptSources: parsed.data.promptSources ?? null,
  };
}
