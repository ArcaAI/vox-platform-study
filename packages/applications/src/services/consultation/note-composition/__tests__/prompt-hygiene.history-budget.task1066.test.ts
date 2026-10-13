/**
 * History trimmed to a per-call prompt budget, OLDEST record first.
 *
 * Under three concurrent consultations the live and pre-summary prompts each carried the client's
 * whole prior-visit history (12.4 KB, every flush) and overflowed the LM Studio context. A budget
 * may cut only history, whole records at a time, oldest first — never today's transcript, the note
 * so far or the clinician's notes. The previous visits are rendered NEWEST first (so the oldest is
 * last); the same-day earlier visits OLDEST first (so the oldest is first).
 */
import { describe, expect, it } from 'vitest';

import { estimateTokens } from '../text-token-count.client';
import { historyLabel, HISTORY_LABEL_PREFIX, previousVisitRecords, sameDayPrequelRecords, trimHistoryOldestFirst } from '../prompt-hygiene';

/** Real records run to kilobytes; a body long enough that the omission marker is small beside it. */
const body = (text: string) => `${text} `.repeat(12).trim();
const VISIT_NEW = `2026-03-03 · NEPHROLOGY · Dr. A · PATIENT CASE SHEET\nChief Complaints\n\n${body('Routine check for chronic kidney disease Stage 2.')}`;
const VISIT_MID = `2025-07-17 · UROLOGY · Dr. B · PATIENT CASE SHEET\nChief Complaints\n\n${body('He had medical check up and was found to have a renal stone.')}`;
const VISIT_OLD = `2024-01-02 · CARDIOLOGY · Dr. C · PATIENT CASE SHEET\nChief Complaints\n\n${body('Follow-up for hypertension; ECG normal sinus rhythm.')}`;
const PREVIOUS = [VISIT_NEW, VISIT_MID, VISIT_OLD].join('\n\n');

const EARLY = `### Earlier visit today (09:10 IST, status CLOSED_COMPLETE)\n${body('Plan: start amlodipine 5 mg.')}`;
const LATE = `### Earlier visit today (11:40 IST, status CLOSED_COMPLETE)\n${body('Plan: recheck BP in one week.')}`;
const PREQUEL = [EARLY, LATE].join('\n\n');

describe('history records', () => {
  it('splits the previous visits at each dated heading, keeping blank lines inside a record', () => {
    expect(previousVisitRecords(PREVIOUS)).toEqual([VISIT_NEW, VISIT_MID, VISIT_OLD]);
  });

  it('treats undated text as one record', () => {
    expect(previousVisitRecords('Free text history.\n\nMore of it.')).toEqual(['Free text history.\n\nMore of it.']);
  });

  it('splits the same-day earlier visits at each block heading', () => {
    expect(sameDayPrequelRecords(PREQUEL)).toEqual([EARLY, LATE]);
  });

  it('labels a history block as not this consultation', () => {
    expect(historyLabel('PREVIOUS CASE NOTES SUMMARY')).toBe(`${HISTORY_LABEL_PREFIX}PREVIOUS CASE NOTES SUMMARY`);
  });
});

describe('trimHistoryOldestFirst', () => {
  it('changes nothing when nothing is over budget', () => {
    const out = trimHistoryOldestFirst({ previousVisits: PREVIOUS, sameDayPrequel: PREQUEL }, 0);
    expect(out).toEqual({ previousVisits: PREVIOUS, sameDayPrequel: PREQUEL, omittedRecords: 0 });
  });

  it('drops the OLDEST previous visit first and says so', () => {
    const out = trimHistoryOldestFirst({ previousVisits: PREVIOUS, sameDayPrequel: PREQUEL }, 10);

    expect(out.omittedRecords).toBe(1);
    expect(out.previousVisits).toContain(VISIT_NEW);
    expect(out.previousVisits).toContain(VISIT_MID);
    expect(out.previousVisits).not.toContain('CARDIOLOGY');
    expect(out.previousVisits).toMatch(/\(1 older history record omitted to fit the prompt budget\)$/);
    expect(out.sameDayPrequel).toBe(PREQUEL);
  });

  it('removes at least the excess, in estimated tokens', () => {
    const before = estimateTokens(PREVIOUS) + estimateTokens(PREQUEL);
    const excess = estimateTokens(VISIT_OLD) + estimateTokens(VISIT_MID) - 60;

    const out = trimHistoryOldestFirst({ previousVisits: PREVIOUS, sameDayPrequel: PREQUEL }, excess);

    expect(before - (estimateTokens(out.previousVisits) + estimateTokens(out.sameDayPrequel))).toBeGreaterThanOrEqual(excess);
    expect(out.previousVisits.startsWith(VISIT_NEW)).toBe(true);
    expect(out.omittedRecords).toBe(2);
  });

  it('reaches the same-day earlier visits only after every previous visit, oldest of the day first', () => {
    const out = trimHistoryOldestFirst({ previousVisits: PREVIOUS, sameDayPrequel: PREQUEL }, estimateTokens(PREVIOUS) + 5);

    expect(out.previousVisits).not.toContain('PATIENT CASE SHEET');
    expect(out.previousVisits).toMatch(/older history records omitted/);
    expect(out.sameDayPrequel).not.toContain('09:10 IST');
    expect(out.sameDayPrequel).toContain(LATE);
  });

  it('never invents history: empty blocks stay empty', () => {
    const out = trimHistoryOldestFirst({ previousVisits: '', sameDayPrequel: '' }, 500);
    expect(out).toEqual({ previousVisits: '', sameDayPrequel: '', omittedRecords: 0 });
  });
});
