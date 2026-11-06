// Activity 2.4 — the ALaaSv3 consultation context schema, derived from (not copied from) the ArcaAI scribe schema.
import fs from 'node:fs';
const ref = JSON.parse(fs.readFileSync(new URL('../results/04-reference-arcaai-scribe-schema.json', import.meta.url))).definition;
const keep = (k) => structuredClone(ref.kinds.find((x) => x.key === k));
const encounter = {
  key: 'encounter', label: 'Encounter', primitive: 'STRUCTURED', phiClass: 'NON_PHI', cardinality: 'ONE', lifecycle: 'PRE', producedBy: ['CLIENT'], required: true,
  description: 'Who sees the patient, where, which visit, and the EMR event id. Opening twice with the same event_id returns the same consultation.',
  fields: {
    type: 'object', required: ['doctor_id', 'event_id', 'department_code', 'visit_type'],
    properties: {
      doctor_id: { type: 'string', minLength: 1, description: 'Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId.' },
      doctor_first_name: { type: 'string', description: 'Clinician given name, used when HOPE provisions the user.' },
      doctor_last_name: { type: 'string', description: 'Clinician family name, used when HOPE provisions the user.' },
      event_id: { type: 'string', minLength: 1, description: 'EMR encounter/appointment id (idempotency key for open).' },
      department_code: { type: 'string', minLength: 1, description: 'HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC.' },
      department_name: { type: 'string', description: 'EMR department display name; informational.' },
      visit_type: { type: 'string', enum: ['new-visit', 'revisit'], description: 'new-visit = new / referral; revisit = follow-up / review.' },
      appointment_at: { type: 'string', description: 'Scheduled date-time (ISO 8601).' },
    },
  },
  userIdentity: { field: 'doctor_id', firstNameField: 'doctor_first_name', lastNameField: 'doctor_last_name' },
  department: { field: 'department_code', by: 'code' },
  visitType: { field: 'visit_type' },
  externalRef: { field: 'event_id' },
};
const patient = {
  key: 'patient', label: 'Patient', primitive: 'STRUCTURED', phiClass: 'PHI', cardinality: 'ONE', lifecycle: 'PRE', producedBy: ['CLIENT'],
  description: 'Patient identity and demographics from the EMR.',
  fields: {
    type: 'object', required: ['patient_name'],
    properties: {
      patient_name: { type: 'string', minLength: 1 },
      mrn: { type: 'string', description: 'Hospital medical record number.' },
      age: { type: 'string', description: 'Age as the EMR states it, e.g. "58 years".' },
      dob: { type: 'string', description: 'Date of birth, YYYY-MM-DD.' },
      gender: { type: 'string', enum: ['male', 'female', 'other', 'unknown'] },
    },
  },
  patientDisplay: { field: 'patient_name' },
};
const encounterTranscripts = {
  key: 'encounter_transcripts', label: 'Encounter Transcripts', primitive: 'STRUCTURED', phiClass: 'PHI', cardinality: 'ONE', lifecycle: 'ANY', producedBy: ['CLIENT'],
  description: 'One or more doctor–patient encounter transcripts of THIS consultation captured outside HOPE (e.g. earlier same-day encounters), oldest first. Used by the summary abstractor alongside HOPE-captured transcripts.',
  fields: {
    type: 'object', required: ['encounters'],
    properties: {
      encounters: {
        type: 'array', minItems: 1,
        items: { type: 'object', required: ['seq', 'text'], properties: { seq: { type: 'integer', minimum: 1 }, text: { type: 'string', minLength: 1 }, label: { type: 'string' }, recordedAt: { type: 'string' } } },
      },
    },
  },
};
const def = {
  schemaVersion: ref.schemaVersion ?? '1.0',
  kinds: [keep('audio_stream'), encounter, patient, keep('vitals'), keep('investigations'), keep('previous_case_notes'), encounterTranscripts, keep('transcript'), keep('work_note'), keep('case_note'), keep('attachment'), keep('context')].map((k) => { if (!k) throw new Error('missing ref kind'); return k; }),
  outputs: [
    { key: 'pre_summary', label: 'Pre-summary', primitive: 'TEXT', description: 'Abstract of prior case notes, generated on demand before the visit.' },
    { key: 'recap', label: 'Recap', primitive: 'TEXT', description: 'Summary of a non-final encounter of this consultation.' },
    { key: 'case_note', label: 'Case-note', primitive: 'TEXT', description: 'Final note of the final encounter, following the department/visit-type template.' },
  ],
};
fs.writeFileSync(new URL('./data/alaasv3_consultation.definition.json', import.meta.url), JSON.stringify(def, null, 2));
console.log('kinds', def.kinds.map((k) => k.key).join(','), 'outputs', def.outputs.map((o) => o.key).join(','));
