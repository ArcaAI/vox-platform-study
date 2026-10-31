/**
 * TASK-1020 — the `same_day_prequel_summary` PRODUCER.
 *
 * A same-day return visit (a morning consultation, then labs, then an afternoon return for the
 * script and plan of care) is a NEW consultation chained to the morning one by
 * `parentConsultationId` (BP-1). The afternoon prompt needs the morning's note as dated, attributed
 * context (BP-6) — and nothing else: a weeks-old prior visit is the carry-forward's business
 * (`prior_visit_summary`, gated by the graph's `carryForward` binding), not a prequel.
 *
 * ## What counts as a prequel
 *
 * The walk goes UP `parentConsultationId`, at most {@link SAME_DAY_PREQUEL_MAX_DEPTH} hops, and
 * collects every ancestor with the SAME patient, the SAME tenant and the SAME `appointmentDate`
 * (date-only; the column is `@db.Date`). It STOPS at the first ancestor that fails any of those:
 * appointment dates only go backwards up a chain, so an earlier day's ancestor means nothing above
 * it can be today's; and a link to another patient is a broken chain whose further ancestors would
 * contaminate the note. A visited-set makes the walk cycle-safe.
 *
 * ## Which note
 *
 * Each ancestor's note is chosen by the SAME authority order the prior-visit carry-forward uses
 * (signed > clinician-modified > raw) through the ONE shared selection,
 * {@link selectAuthoritativeNoteText}, without its citation labels ({@link selectCarriedNoteText},
 * BUG-413). An ancestor with no note yet contributes no block.
 *
 * ## Unconditional, and never throws
 *
 * Produced whenever a same-day ancestor exists — no graph binding gates it (orchestrator decision,
 * TASK-1020): a same-day return is the one case where the earlier note is not "history" but the
 * first half of the same day's care. Everything is best-effort: an unwired reader, a missing or
 * foreign row, or a store error degrades to "no prequel", because context is supplementary and a
 * clinical note must still be produced.
 */
import { ContextItemType } from '@arcaai/domains';

import { ENCOUNTER_RECAP_SCHEMA } from '../fact-ledger/encounter-recap.renderer';
import { formatElapsed } from '../note-composition/elapsed-minutes';
import {
  CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT,
  CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_KEY,
  isValidTimeZone,
} from '../../settings-registry/descriptors/consultation-appointment-day.descriptors';
import { readPreviousVisitRefs } from '../consultation/previous-visit-refs';
import { selectCarriedNoteText, type AuthoritativeNoteReader } from './prior-visit-summary';

/** How many ancestors the walk visits at most. */
export const SAME_DAY_PREQUEL_MAX_DEPTH = 5;

/** The fields of a consultation row the walk reads. A `ConsultationEntity` satisfies it. */
export interface SameDayPrequelSubject {
  id: string;
  tenantId?: string | null;
  patientId?: string | null;
  appointmentDate?: Date | string | null;
  parentConsultationId?: string | null;
  status?: string | null;
  createdAt?: Date | string | null;
  /** The consultation's current encounter — read by {@link resolveEarlierEncounters}. */
  currentEncounterSeq?: number | null;
  /** BUG-069 — carries the other selected previous visits (`previousVisitRefs`). */
  metadata?: unknown;
}

/** The two repository reads the producer needs. Both optional so an unwired caller degrades. */
export interface SameDayPrequelReaders {
  consultationRepository?: { findById(id: string): Promise<unknown> } | null;
  contextItemRepository?: AuthoritativeNoteReader | null;
}

export interface SameDayPrequel {
  /** The rendered blocks, oldest visit first, or `''`. */
  summary: string;
  /** `true` exactly when `summary` is non-empty. */
  hasSameDayPrequel: boolean;
}

const NO_PREQUEL: SameDayPrequel = Object.freeze({ summary: '', hasSameDayPrequel: false });

/** Whether a rendered prequel carries anything. The flag `trigger.context.same_day_prequel` is this. */
export function hasSameDayPrequel(summary: string | null | undefined): boolean {
  return typeof summary === 'string' && summary.trim().length > 0;
}

/** `YYYY-MM-DD` of a date-only value, or `null` when it cannot be read as one. */
function dayOf(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
    if (match) return match[1]!;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

/**
 * Locales tried, in order, for a zone's SHORT name. The abbreviation CLDR prints depends on the
 * locale (`Asia/Kolkata` is `IST` only in `en-IN`, `Europe/London` is `BST` only in `en-GB`), so
 * the first locale that yields a NAME rather than a `GMT±h` offset wins; a zone with no common
 * abbreviation keeps the offset, which is unambiguous.
 */
const ZONE_NAME_LOCALES = ['en-US', 'en-IN', 'en-GB'] as const;

/** `HH:MM <zone>` of a timestamp in `timeZone` (e.g. `21:56 IST`), or `null`. */
function localTimeOf(value: Date | string | null | undefined, timeZone: string): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  let rendered: string | null = null;
  for (const locale of ZONE_NAME_LOCALES) {
    const parts = new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
      timeZoneName: 'short',
    }).formatToParts(date);
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
    const zone = part('timeZoneName');
    rendered ??= `${part('hour')}:${part('minute')} ${zone}`;
    if (!/^(GMT|UTC)[+-]/.test(zone)) return `${part('hour')}:${part('minute')} ${zone}`;
  }
  return rendered;
}

/**
 * The zone a same-day prequel states its times in — the tenant's `consultation.appointmentDay.timeZone`
 * (tenant → SYSTEM → `UTC`), the same zone that decides which DAY a visit is on. Never throws: an
 * unwired settings graph, no tenant, a value this runtime cannot resolve, or a failed read all answer
 * the `UTC` default, because a time label must never cost the clinician a note.
 */
export async function resolveSameDayPrequelTimeZone(
  settings: { resolveEffective(key: string, ctx: { tenantId: string }): Promise<{ value: unknown }> } | null | undefined,
  tenantId: string | null | undefined,
): Promise<string> {
  if (!settings || !tenantId) return CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT;
  try {
    const { value } = await settings.resolveEffective(CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_KEY, { tenantId });
    return isValidTimeZone(value) ? value : CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT;
  } catch {
    return CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT;
  }
}

/** Same patient, same tenant, same day — each side must STATE the value; absence is never equality. */
function isSameDaySibling(subject: SameDayPrequelSubject, candidate: SameDayPrequelSubject): boolean {
  if (!subject.patientId || !candidate.patientId || subject.patientId !== candidate.patientId) return false;
  if (subject.tenantId && candidate.tenantId && subject.tenantId !== candidate.tenantId) return false;
  const day = dayOf(subject.appointmentDate);
  return day !== null && day === dayOf(candidate.appointmentDate);
}

function renderBlock(ancestor: SameDayPrequelSubject, note: string, timeZone: string): string {
  const when = localTimeOf(ancestor.createdAt, timeZone) ?? 'time unknown';
  const status = ancestor.status ? String(ancestor.status) : 'unknown';
  // Whole: the note composer's token budget decides what fits, never a character cut.
  return `### Earlier visit today (${when}, status ${status})\n${note}`;
}

/** Options for {@link resolveSameDayPrequel}. */
export interface SameDayPrequelOptions {
  /** IANA zone each block's time is stated in — see {@link resolveSameDayPrequelTimeZone}. Absent or unresolvable ⇒ `UTC`. */
  timeZone?: string | null;
  /**
   * TASK-1075 item 5 — when the current encounter began (the prompt context is resolved at its start);
   * the interval since the most recent previous encounter is measured to it. Absent ⇒ now.
   */
  now?: Date;
  /**
   * TASK-1078 (e2e r7 L2) — when an encounter of THIS consultation started. With it the interval since
   * the last visit runs from the previous encounter's start to the current one's, the measure the final
   * note uses (`note-input-composer`); without it (or when it is unknown) from the previous encounter's
   * recap to `now`. Read by {@link resolveEarlierEncounters} only; a throw counts as unknown.
   */
  encounterStartedAt?: (seq: number) => Promise<Date | string | null | undefined>;
}

/**
 * The same-day prequel for `subject`: one block per same-day ancestor with a note, oldest first,
 * joined by a blank line — `### Earlier visit today (<HH:MM zone>, status <status>)\n<note>`, the
 * time in `options.timeZone` (the tenant's day zone).
 */
export async function resolveSameDayPrequel(
  readers: SameDayPrequelReaders,
  subject: SameDayPrequelSubject | null | undefined,
  options: SameDayPrequelOptions = {},
): Promise<SameDayPrequel> {
  const consultations = readers.consultationRepository;
  const notes = readers.contextItemRepository;
  if (!subject?.parentConsultationId || !consultations || !notes) return NO_PREQUEL;
  const ancestors = await walkAncestors(consultations, subject, (parent) => isSameDaySibling(subject, parent));
  return renderPrequel(ancestors, (id) => selectCarriedNoteText(notes, id), options);
}

/**
 * The ancestors of `subject` up `parentConsultationId`, NEAREST first, at most
 * {@link SAME_DAY_PREQUEL_MAX_DEPTH} hops, stopping at the first one `keep` refuses, a cycle, or an
 * unreadable row. Never throws.
 */
async function walkAncestors(
  consultations: NonNullable<SameDayPrequelReaders['consultationRepository']>,
  subject: SameDayPrequelSubject,
  keep: (parent: SameDayPrequelSubject) => boolean,
): Promise<SameDayPrequelSubject[]> {
  const ancestors: SameDayPrequelSubject[] = [];
  const visited = new Set<string>([subject.id]);
  let current: SameDayPrequelSubject = subject;
  for (let depth = 0; depth < SAME_DAY_PREQUEL_MAX_DEPTH; depth += 1) {
    const parentId = current.parentConsultationId;
    if (!parentId || visited.has(parentId)) break;
    visited.add(parentId);
    // A deleted parent is filtered out by the soft-delete extension and the repository THROWS —
    // that ends the chain, it does not fail the prompt.
    // swallow-ok: an unreadable ancestor ends the walk; the prequel is supplementary prompt context
    const parent = (await consultations.findById(parentId).catch(() => null)) as SameDayPrequelSubject | null;
    // A row answering for another id (never the subject itself) ends the chain too.
    if (!parent || parent.id === subject.id || !keep(parent)) break;
    ancestors.push(parent);
    current = parent;
  }
  return ancestors;
}

/** The prequel blocks of the same-day ancestors (nearest first), oldest first. Never throws. */
async function renderPrequel(
  ancestors: readonly SameDayPrequelSubject[],
  noteOf: (id: string) => Promise<string | null>,
  options: SameDayPrequelOptions,
): Promise<SameDayPrequel> {
  try {
    const timeZone = isValidTimeZone(options.timeZone) ? options.timeZone : CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT;
    const blocks: string[] = [];
    // Collected nearest-first; rendered oldest-first so the day reads in order.
    for (const ancestor of [...ancestors].reverse()) {
      // BUG-413 — uncited: the ancestor's labels name ITS segments, not this consultation's.
      const note = await noteOf(ancestor.id);
      if (note) blocks.push(renderBlock(ancestor, note, timeZone));
    }
    const summary = blocks.join('\n\n');
    return { summary, hasSameDayPrequel: hasSameDayPrequel(summary) };
  } catch {
    // PHI-safe by construction: nothing about the failure is carried. The prompt proceeds without
    // a prequel, which is exactly the state of every consultation that has no same-day ancestor.
    return NO_PREQUEL;
  }
}

// =================================================================================================
// BUG-057 — the previous visits a revisit names, for its pre-summary
// =================================================================================================

/** What {@link resolveRevisitHistory} found. */
export interface RevisitHistory {
  /** Exactly what {@link resolveSameDayPrequel} answers for the same subject. */
  prequel: SameDayPrequel;
  /** One record per earlier-day ancestor with a note, the named parent first (newest first). */
  previousVisits: string[];
}

const NO_HISTORY: RevisitHistory = Object.freeze({ prequel: NO_PREQUEL, previousVisits: [] });

/**
 * BUG-057 (OD-1, 2026-10-31, Tap Huynh) — a revisit's same-day prequel AND the notes of its
 * earlier-day ancestors, from ONE walk up `parentConsultationId` (at most
 * {@link SAME_DAY_PREQUEL_MAX_DEPTH} hops; each note read once).
 *
 * The walk stops at another patient or tenant, a cycle or an unreadable row, but NOT at an earlier
 * day. The prequel is its leading same-day run, which is exactly where {@link resolveSameDayPrequel}'s
 * own walk stops. Every other ancestor with a note becomes a `previousVisits` record,
 * `<YYYY-MM-DD> · Previous visit|Earlier visit · status <s>` then the uncited note: the
 * `previous_case_notes_summary` record shape (`previousVisitRecords`), so the pre-summary budget
 * trims whole records, oldest first. The two halves fail independently, as when they were two
 * readers. Never throws.
 */
export async function resolveRevisitHistory(
  readers: SameDayPrequelReaders,
  subject: SameDayPrequelSubject | null | undefined,
  options: SameDayPrequelOptions = {},
): Promise<RevisitHistory> {
  const consultations = readers.consultationRepository;
  const notes = readers.contextItemRepository;
  if (!subject?.parentConsultationId || !consultations || !notes) return NO_HISTORY;

  const ancestors = await walkAncestors(consultations, subject, (parent) => isSameChain(subject, parent));
  const sameDayRun = ancestors.findIndex((ancestor) => !isSameDaySibling(subject, ancestor));
  const sameDay = sameDayRun === -1 ? ancestors : ancestors.slice(0, sameDayRun);
  const cache = new Map<string, Promise<string | null>>();
  const noteOf = (id: string): Promise<string | null> => {
    if (!cache.has(id)) cache.set(id, selectCarriedNoteText(notes, id));
    return cache.get(id)!;
  };

  const prequel = await renderPrequel(sameDay, noteOf, options);
  const refs = readPreviousVisitRefs(subject.metadata);
  // By consultation id: every read returns a fresh row, so a selected visit that is also a same-day
  // ancestor is a different object from the one the prequel holds (BUG-069 review).
  const inPrequel = new Set(sameDay.map((visit) => visit.id));
  let previousVisits: string[] = [];
  try {
    const visits =
      refs.length === 0
        ? ancestors.map((ancestor, depth) => ({ visit: ancestor, named: depth === 0 }))
        : await withSelectedVisits(consultations, subject, ancestors, refs);
    const rendered: Array<{ visit: SameDayPrequelSubject; record: string }> = [];
    for (const { visit, named } of visits) {
      // The prequel carries its same-day run. With one parent that is every same-day ancestor (the
      // pre-BUG-069 rule); a same-day visit SELECTED beside it is not in the prequel, so it is kept.
      if (refs.length === 0 ? isSameDaySibling(subject, visit) : inPrequel.has(visit.id)) continue;
      const note = await noteOf(visit.id);
      if (note) rendered.push({ visit, record: renderChainRecord(visit, note, named) });
    }
    // One parent: already newest first by construction. Several: ordered by visit date, so the
    // budget trim (oldest first) reads the history the way it is rendered.
    if (refs.length > 0) rendered.sort((a, b) => visitTime(b.visit) - visitTime(a.visit));
    previousVisits = rendered.map((entry) => entry.record);
  } catch {
    // PHI-safe by construction: nothing about the failure is carried.
    previousVisits = [];
  }
  return { prequel, previousVisits };
}

/**
 * BUG-069 (OD-1/OD-3) — the parent's chain plus the other selected visits and their chains, each
 * visit once, at most {@link SAME_DAY_PREQUEL_MAX_DEPTH}. The selected visits come first, so a deep
 * ancestor never pushes out a visit the clinician picked. Every extra visit passes the walk's own
 * stops: same patient and tenant, readable (a soft-deleted row throws), never the subject.
 */
async function withSelectedVisits(
  consultations: NonNullable<SameDayPrequelReaders['consultationRepository']>,
  subject: SameDayPrequelSubject,
  ancestors: readonly SameDayPrequelSubject[],
  refs: readonly string[],
): Promise<Array<{ visit: SameDayPrequelSubject; named: boolean }>> {
  const keep = (candidate: SameDayPrequelSubject) => candidate.id !== subject.id && isSameChain(subject, candidate);
  const selected: SameDayPrequelSubject[] = [];
  const extraChains: SameDayPrequelSubject[] = [];
  for (const id of refs) {
    // swallow-ok: an unreadable or deleted selected visit is left out; the history is supplementary
    const visit = (await consultations.findById(id).catch(() => null)) as SameDayPrequelSubject | null;
    if (!visit || visit.id !== id || !keep(visit)) continue;
    selected.push(visit);
    extraChains.push(...(await walkAncestors(consultations, visit, keep)));
  }
  const ordered = [
    ...(ancestors[0] ? [{ visit: ancestors[0], named: true }] : []),
    ...selected.map((visit) => ({ visit, named: true })),
    ...ancestors.slice(1).map((visit) => ({ visit, named: false })),
    ...extraChains.map((visit) => ({ visit, named: false })),
  ];
  const seen = new Set<string>();
  const visits: Array<{ visit: SameDayPrequelSubject; named: boolean }> = [];
  for (const entry of ordered) {
    if (seen.has(entry.visit.id)) continue;
    seen.add(entry.visit.id);
    visits.push(entry);
  }
  return visits.slice(0, SAME_DAY_PREQUEL_MAX_DEPTH);
}

/** A visit's time for ordering: its appointment day, else its creation. */
function visitTime(visit: SameDayPrequelSubject): number {
  const day = dayOf(visit.appointmentDate) ?? dayOf(visit.createdAt);
  return day ? Date.parse(day) : Number.NEGATIVE_INFINITY;
}
/** Same patient and same tenant — each side must STATE the patient; absence is never equality. */
function isSameChain(subject: SameDayPrequelSubject, candidate: SameDayPrequelSubject): boolean {
  if (!subject.patientId || !candidate.patientId || subject.patientId !== candidate.patientId) return false;
  return !(subject.tenantId && candidate.tenantId && subject.tenantId !== candidate.tenantId);
}

function renderChainRecord(ancestor: SameDayPrequelSubject, note: string, named: boolean): string {
  const heading = [
    dayOf(ancestor.appointmentDate) ?? dayOf(ancestor.createdAt) ?? 'date unknown',
    named ? 'Previous visit' : 'Earlier visit',
    `status ${ancestor.status ? String(ancestor.status) : 'unknown'}`,
  ].join(' · ');
  return `${heading}\n${note}`;
}

// =================================================================================================
// TASK-1068 D-1 — the consultation's OWN earlier encounters
// =================================================================================================

/** The one read {@link resolveEarlierEncounters} makes: an encounter's ENCOUNTER_RECAP item. */
export interface EarlierEncounterReader {
  findEncounterArtifact(
    consultationId: string,
    type: ContextItemType.ENCOUNTER_RECAP,
    encounterSeq: number,
  ): Promise<{ content?: string | null; createdAt?: Date | string | null } | null | undefined>;
}

/** `YYYY-MM-DD HH:MM <zone>` of a timestamp in `timeZone`, or `null`. */
function localDateTimeOf(value: Date | string | null | undefined, timeZone: string): string | null {
  const time = localTimeOf(value, timeZone);
  if (!time) return null;
  const date = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(
    value instanceof Date ? value : new Date(value as string),
  );
  return `${date} ${time}`;
}

/** The recap sections whose lines are the encounter's PLAN — what a later visit reviews (TASK-1073). */
const RECAP_PLAN_SECTION_KEYS: ReadonlySet<string> = new Set(['sent_for', 'still_open']);

/**
 * A recap's sections as `Label:` + `- line` text, without its citation labels, and the lines of its
 * plan sections (`sent_for`, `still_open`); `body` is `''` when unreadable.
 */
function recapLines(content: string | null | undefined): { body: string; plan: string[] } {
  const none = { body: '', plan: [] };
  if (!content) return none;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return none;
  }
  const body = parsed as { schema?: unknown; sections?: unknown };
  if (!body || body.schema !== ENCOUNTER_RECAP_SCHEMA || !Array.isArray(body.sections)) return none;
  const lines: string[] = [];
  const plan: string[] = [];
  for (const section of body.sections as Array<{ key?: unknown; label?: unknown; lines?: unknown }>) {
    const texts = (Array.isArray(section?.lines) ? section.lines : [])
      .map((line: { text?: unknown }) => (typeof line?.text === 'string' ? line.text.trim() : ''))
      .filter((text: string) => text.length > 0);
    if (texts.length === 0 || typeof section.label !== 'string') continue;
    lines.push(`${section.label}:`, ...texts.map((text: string) => `- ${text}`));
    if (typeof section.key === 'string' && RECAP_PLAN_SECTION_KEYS.has(section.key)) plan.push(...texts);
  }
  return { body: lines.join('\n'), plan };
}

/**
 * The consultation's OWN earlier encounters, oldest first — one block per encounter before
 * `subject.currentEncounterSeq` whose recap is readable: `### Encounter <n> of this consultation
 * (<YYYY-MM-DD HH:MM zone>)` (the recap's time, in `options.timeZone`), then its sections. The last
 * one is named the patient's most recent previous visit, so an "interval since last visit" reads
 * it rather than the client's older record (TASK-1068 D-1). The recap's citation labels are left
 * out: an earlier encounter's `S7` names another line in this encounter's transcript.
 *
 * `''` for a first encounter. Never throws — the block is supplementary prompt context.
 */
export async function resolveEarlierEncounters(
  reader: EarlierEncounterReader | null | undefined,
  subject: Pick<SameDayPrequelSubject, 'id' | 'currentEncounterSeq'> | null | undefined,
  options: SameDayPrequelOptions = {},
): Promise<string> {
  const current = subject?.currentEncounterSeq;
  if (!reader || !subject?.id || typeof current !== 'number' || current < 2) return '';
  const timeZone = isValidTimeZone(options.timeZone) ? options.timeZone : CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT;
  const blocks: Array<{
    head: string;
    body: string;
    when: string | null;
    plan: string[];
    seq: number;
    elapsedMs: number | null;
    fromStart?: boolean;
  }> = [];
  const now = (options.now ?? new Date()).getTime();
  const startOf = async (seq: number): Promise<number | null> => {
    try {
      const value = await options.encounterStartedAt?.(seq);
      const at = value ? new Date(value).getTime() : Number.NaN;
      return Number.isNaN(at) ? null : at;
    } catch {
      // swallow-ok: an unreadable start time falls back to the recap's time
      return null;
    }
  };
  const currentStart = options.encounterStartedAt ? await startOf(current) : null;
  for (let seq = 1; seq < current; seq += 1) {
    try {
      const recap = await reader.findEncounterArtifact(subject.id, ContextItemType.ENCOUNTER_RECAP, seq);
      const { body, plan } = recapLines(recap?.content);
      if (!body) continue;
      const when = localDateTimeOf(recap?.createdAt, timeZone);
      const at = recap?.createdAt ? new Date(recap.createdAt).getTime() : Number.NaN;
      // TASK-1078 — start to start when both are known (the final note's measure), else recap to now.
      const previousStart = currentStart !== null ? await startOf(seq) : null;
      const fromStart = currentStart !== null && previousStart !== null && currentStart >= previousStart;
      const elapsedMs = fromStart ? currentStart - previousStart : Number.isNaN(at) ? null : now - at;
      blocks.push({ head: `### Encounter ${seq} of this consultation${when ? ` (${when})` : ''}`, body, when, plan, seq, elapsedMs, fromStart });
    } catch {
      // swallow-ok: an unreadable recap leaves that encounter out; the prompt proceeds without it
      continue;
    }
  }
  return blocks
    .map((block, index) =>
      index === blocks.length - 1
        ? [`${block.head} — the patient's most recent previous visit`, block.body, ...previousVisitLines(block)].join('\n')
        : [block.head, block.body].join('\n'),
    )
    .join('\n\n');
}

/**
 * TASK-1073 D-1 — what the most recent previous encounter grounds, stated rather than left to the
 * model: "Interval since last visit" runs from its time, and its plan (what it sent the patient for
 * and left open) is the previous plan the current visit reviews. Naming the block "the most recent
 * previous visit" alone still produced "Interval … is not stated" and a "Review of previous plan"
 * that listed the current visit's own changes.
 */
function previousVisitLines(block: {
  when: string | null;
  plan: readonly string[];
  seq: number;
  elapsedMs: number | null;
  fromStart?: boolean;
}): string[] {
  // TASK-1075 item 5 — the interval itself, never the clock time: e2e r4 copied "runs from this
  // encounter, 2026-10-18 08:25 UTC" into the note as "runs from 2026-10-18 08:25 UTC".
  const interval = block.elapsedMs !== null && block.elapsedMs >= 0 ? duration(block.elapsedMs) : null;
  // TASK-1092 w6c (R20-8) — the template asks for the date the interval runs from: the calendar DATE
  // of the previous encounter (never its clock time) rides the interval it writes.
  const day = /^\d{4}-\d{2}-\d{2}/.exec(block.when ?? '')?.[0];
  const written = day ? `${interval} since the previous visit on ${day}` : interval;
  const lines = interval
    ? [
        `Interval since last visit: ${interval} (Encounter ${block.seq} ${block.fromStart ? 'began' : 'ended'} ${interval} before this visit began) — write the interval as "${written}", never as a clock time.`,
      ]
    : block.when
      ? [`Interval since last visit: runs from this encounter, ${block.when}.`]
      : [];
  if (block.plan.length > 0) lines.push('Previous plan to review at this visit (from this encounter):', ...block.plan.map((text) => `- ${text}`));
  return lines;
}

/** The shared interval wording (`formatElapsed`) — the same string the final note writes. */
const duration = (ms: number): string => formatElapsed(ms);
