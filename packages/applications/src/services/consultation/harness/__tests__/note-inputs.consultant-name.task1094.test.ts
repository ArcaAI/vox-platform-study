/**
 * TASK-1094 D4 (owner) — the note's "Prepared by" is the consultant name the client (ALaaS) sent for the
 * encounter (`context.encounter.consultant_name`), never the HOPE user's display name. Pinned here: the
 * data path from the persisted `encounter` context item to `NoteIdentity.consultantName`.
 */
import { describe, expect, it, vi } from 'vitest';

import { noteIdentityOf } from '../note-inputs';
import { CLIENT_ENCOUNTER_KIND_KEY, ClientClinicalContextReader } from '../../context/client-clinical-context';

describe('noteIdentityOf — consultant name (TASK-1094 D4)', () => {
  it("maps the encounter's consultant_name to consultantName, beside the HOPE clinician", () => {
    expect(
      noteIdentityOf({ metadata: { patientRegNo: 'REG-1' } }, 'Sophia Lee', { consultant_name: ' Dr. ANEESH SUGUNAN ', event_id: 'EV1' }),
    ).toEqual({
      patientRegNo: 'REG-1',
      clinicianName: 'Sophia Lee',
      consultantName: 'Dr. ANEESH SUGUNAN',
    });
  });

  it('a consultant name alone is an identity; a blank or non-string one is absent', () => {
    expect(noteIdentityOf({ metadata: null }, null, { consultant_name: 'Dr X' })).toEqual({ consultantName: 'Dr X' });
    expect(noteIdentityOf({ metadata: null }, null, { consultant_name: '  ' })).toBeNull();
    expect(noteIdentityOf({ metadata: null }, null, { consultant_name: 42 })).toBeNull();
    expect(noteIdentityOf({ metadata: null }, null, null)).toBeNull();
  });
});

describe('ClientClinicalContextReader.readEncounter (TASK-1094 D4)', () => {
  it('reads the newest `encounter` context item as its payload', async () => {
    const repository = {
      findLatestByKindKey: vi.fn(async (_id: string, kindKey: string) =>
        kindKey === CLIENT_ENCOUNTER_KIND_KEY
          ? { id: 'ci-enc', kindKey, content: JSON.stringify({ consultant_name: 'Dr Y', event_id: 'EV2' }) }
          : null,
      ),
    };
    const reader = new ClientClinicalContextReader(repository as never, async (entity: any) => entity.content ?? null);

    expect(await reader.readEncounter('c-1')).toEqual({ consultant_name: 'Dr Y', event_id: 'EV2' });
    expect(repository.findLatestByKindKey).toHaveBeenCalledWith('c-1', 'encounter');
  });

  it('is null when there is no item, the body is not JSON, or the read fails', async () => {
    const none = new ClientClinicalContextReader({ findLatestByKindKey: vi.fn(async () => null) } as never, async () => null);
    expect(await none.readEncounter('c-1')).toBeNull();
    const bad = new ClientClinicalContextReader(
      { findLatestByKindKey: vi.fn(async () => ({ content: 'not json' })) } as never,
      async (e: any) => e.content,
    );
    expect(await bad.readEncounter('c-1')).toBeNull();
    const failing = new ClientClinicalContextReader(
      {
        findLatestByKindKey: vi.fn(async () => {
          throw new Error('db');
        }),
      } as never,
      async () => null,
    );
    expect(await failing.readEncounter('c-1')).toBeNull();
  });
});
