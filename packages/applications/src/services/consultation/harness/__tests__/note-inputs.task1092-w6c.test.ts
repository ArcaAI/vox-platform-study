/**
 * TASK-1092 w6c — what the harness hands the note composer beyond the transcript:
 *   R20-5 the clinician's case / work notes, marked as the clinician's and stamped with the encounter they
 *         were written in (so the current encounter's reach the Today block);
 *   R20-8 the encounter metadata: registration number (consultation metadata) and the clinician's name.
 */
import { describe, expect, it, vi } from 'vitest';

import { clinicianNameOf, clinicianNoteResults, noteIdentityOf } from '../note-inputs';

const note = (id: string, content: string, encounterSeq: number | null = null) => ({ id, currentVersionNumber: 2, content, encounterSeq });

describe('clinicianNoteResults (R20-5)', () => {
  it('marks case and work notes as the clinician’s and keeps their encounter', () => {
    const out = clinicianNoteResults([note('cn1', ' stress test referral ', 2)], [note('wn1', 'BP recheck due', null)], new Set());
    expect(out).toEqual([
      { itemId: 'cn1', versionNumber: 2, text: 'Case note: stress test referral', clinicianNote: true, encounterSeq: 2 },
      { itemId: 'wn1', versionNumber: 2, text: 'Work note: BP recheck due', clinicianNote: true, encounterSeq: null },
    ]);
  });

  it('leaves out an empty note and a case note the clinic materialised from its stated previous visits', () => {
    const out = clinicianNoteResults([note('a', '  '), note('b', 'seen 2026-06-20: diet control')], [], new Set(['seen 2026-06-20: diet control']));
    expect(out).toEqual([]);
  });
});

describe('noteIdentityOf / clinicianNameOf (R20-8)', () => {
  it('reads the registration number from the consultation metadata and states the clinician', () => {
    expect(noteIdentityOf({ metadata: { patientRegNo: ' REG-4471 ', source: 'alaas' } }, 'Dr ANEESH SUGUNAN')).toEqual({
      patientRegNo: 'REG-4471',
      clinicianName: 'Dr ANEESH SUGUNAN',
    });
  });

  it('invents nothing: no metadata, no name ⇒ no identity', () => {
    expect(noteIdentityOf({ metadata: null }, null)).toBeNull();
    expect(noteIdentityOf({ metadata: { patientRegNo: 4471 } }, '  ')).toBeNull();
  });

  it('the clinician is named by the profile name, else the username; unreadable ⇒ null', async () => {
    const users = {
      findById: vi.fn(async (id: string) =>
        id === 'u1'
          ? { username: 'aneesh', UserProfile: { firstName: 'Aneesh', lastName: 'Sugunan' } }
          : id === 'u2'
            ? { username: 'Dr ANEESH SUGUNAN', UserProfile: null }
            : null,
      ),
    };
    expect(await clinicianNameOf(users as never, 'u1')).toBe('Aneesh Sugunan');
    expect(await clinicianNameOf(users as never, 'u2')).toBe('Dr ANEESH SUGUNAN');
    expect(await clinicianNameOf(users as never, 'missing')).toBeNull();
    expect(await clinicianNameOf(users as never, null)).toBeNull();
    expect(await clinicianNameOf(undefined, 'u1')).toBeNull();
    expect(await clinicianNameOf({ findById: vi.fn().mockRejectedValue(new Error('db')) } as never, 'u1')).toBeNull();
  });
});
