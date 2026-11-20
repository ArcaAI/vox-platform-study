import { describe, expect, it } from 'vitest';

import { buildPlaygroundOpenContext, localDay } from '../open-context';

/** The UAT tenant's `encounter` kind, as `GET tenants/me/context-schema` serves it (BUG-441). */
const ENCOUNTER_KIND = {
  key: 'encounter',
  primitive: 'STRUCTURED',
  required: true,
  userIdentity: { field: 'doctor_id', firstNameField: 'doctor_first_name', lastNameField: 'doctor_last_name' },
  department: { by: 'code', field: 'department_code' },
  externalRef: { field: 'event_id' },
  visitType: { field: 'visit_type' },
  fields: {
    type: 'object',
    required: ['doctor_id', 'event_id', 'department_code', 'visit_type'],
    properties: {
      doctor_id: { type: 'string', minLength: 1 },
      event_id: { type: 'string', minLength: 1 },
      department_code: { type: 'string', minLength: 1 },
      visit_type: { type: 'string', enum: ['new-visit', 'revisit'] },
      appointment_at: { type: 'string' },
    },
  },
};

const OPTIONAL_KIND = { key: 'labs', primitive: 'STRUCTURED', fields: { type: 'object', properties: { note: { type: 'string' } } } };

const base = {
  definition: { kinds: [ENCOUNTER_KIND, OPTIONAL_KIND] },
  departmentCode: 'NEUR',
  doctorId: 'user-1',
  patientId: 'patient-1',
  today: '2026-11-20',
};

describe('buildPlaygroundOpenContext (BUG-441, issue #68)', () => {
  it('fills the required encounter kind from the schema bindings for a first visit', () => {
    expect(buildPlaygroundOpenContext(base)).toEqual({
      encounter: {
        doctor_id: 'user-1',
        department_code: 'NEUR',
        visit_type: 'new-visit',
        event_id: 'playground:patient-1:2026-11-20:first',
      },
    });
  });

  it('declares a revisit and gives it its own event id, so it cannot match the previous visit', () => {
    const revisit = buildPlaygroundOpenContext({ ...base, parentConsultationId: 'consult-9' });
    expect(revisit?.encounter).toMatchObject({ visit_type: 'revisit', event_id: 'playground:patient-1:2026-11-20:consult-9' });
    expect(revisit?.encounter.event_id).not.toBe(buildPlaygroundOpenContext(base)?.encounter.event_id);
  });

  it('keeps the event id stable across repeated opens of the same visit', () => {
    expect(buildPlaygroundOpenContext(base)).toEqual(buildPlaygroundOpenContext(base));
  });

  it('sends nothing when no schema is known, so today’s open is unchanged', () => {
    expect(buildPlaygroundOpenContext({ ...base, definition: undefined })).toBeUndefined();
    expect(buildPlaygroundOpenContext({ ...base, definition: { kinds: [OPTIONAL_KIND] } })).toBeUndefined();
  });

  it('sends nothing rather than a partial context when a required value cannot be filled', () => {
    expect(buildPlaygroundOpenContext({ ...base, departmentCode: null })).toBeUndefined();
    expect(buildPlaygroundOpenContext({ ...base, doctorId: null })).toBeUndefined();
    const unknownField = {
      ...ENCOUNTER_KIND,
      fields: { ...ENCOUNTER_KIND.fields, required: [...ENCOUNTER_KIND.fields.required, 'mrn'], properties: { ...ENCOUNTER_KIND.fields.properties, mrn: { type: 'string' } } },
    };
    expect(buildPlaygroundOpenContext({ ...base, definition: { kinds: [unknownField] } })).toBeUndefined();
  });

  it('matches the visit-type enum the tenant declares, whatever its spelling', () => {
    const snake = {
      ...ENCOUNTER_KIND,
      fields: { ...ENCOUNTER_KIND.fields, properties: { ...ENCOUNTER_KIND.fields.properties, visit_type: { type: 'string', enum: ['New_Visit', 'Revisit'] } } },
    };
    const def = { kinds: [snake] };
    expect(buildPlaygroundOpenContext({ ...base, definition: def })?.encounter.visit_type).toBe('New_Visit');
    expect(buildPlaygroundOpenContext({ ...base, definition: def, parentConsultationId: 'c1' })?.encounter.visit_type).toBe('Revisit');
    const foreign = { ...ENCOUNTER_KIND, fields: { ...ENCOUNTER_KIND.fields, properties: { ...ENCOUNTER_KIND.fields.properties, visit_type: { type: 'string', enum: ['initial', 'followup'] } } } };
    expect(buildPlaygroundOpenContext({ ...base, definition: { kinds: [foreign] } })).toBeUndefined();
  });

  it('does not resolve a department by name (only by code can the console name one)', () => {
    const byName = { ...ENCOUNTER_KIND, department: { by: 'name', field: 'department_code' } };
    expect(buildPlaygroundOpenContext({ ...base, definition: { kinds: [byName] } })).toBeUndefined();
  });

  it('tolerates a malformed definition', () => {
    expect(buildPlaygroundOpenContext({ ...base, definition: { kinds: 'nope' } })).toBeUndefined();
    expect(buildPlaygroundOpenContext({ ...base, definition: null })).toBeUndefined();
  });

  it('formats the local day as YYYY-MM-DD', () => {
    expect(localDay(new Date(2026, 10, 5))).toBe('2026-11-05');
  });
});
