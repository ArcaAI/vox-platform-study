/**
 * TASK-1183 (GitHub arcaai/project-hope#104) — the TEXT_GENERATION agent's `parameters.note`
 * block: a three-valued fact-ledger switch and a three-valued inline-citations switch, both
 * tenant-editable, read tolerantly.
 */
import { jsonSchemaValueProblems } from '@arcaai/json-schema-subset';
import { describe, expect, it } from 'vitest';
import { AGENT_PARAMETER_SCHEMAS, TENANT_EDITABLE_PARAMETER_PATHS, platformManagedPaths, readAgentNoteOutput } from '../agent-schemas';

const schema = AGENT_PARAMETER_SCHEMAS.TEXT_GENERATION as Record<string, unknown>;

describe('parameters.note — schema (A-5)', () => {
  it.each([
    [{ note: { factLedger: 'off' } }],
    [{ note: { factLedger: 'on', citations: 'off' } }],
    [{ note: { citations: 'inherit' } }],
    [{}],
  ])('accepts %j', (value) => {
    expect(jsonSchemaValueProblems(schema, value)).toEqual([]);
  });

  it.each([
    [{ note: { factLedger: true } }],
    [{ note: { factLedger: 'disabled' } }],
    [{ note: { citations: 'off', other: 1 } }],
  ])('refuses %j', (value) => {
    expect(jsonSchemaValueProblems(schema, value).length).toBeGreaterThan(0);
  });

  it('both switches are tenant-editable, never platform-managed', () => {
    expect(TENANT_EDITABLE_PARAMETER_PATHS.TEXT_GENERATION).toEqual(expect.arrayContaining(['note.factLedger', 'note.citations']));
    expect(platformManagedPaths('TEXT_GENERATION')).not.toEqual(expect.arrayContaining(['note.factLedger']));
    expect(platformManagedPaths('TEXT_GENERATION')).not.toEqual(expect.arrayContaining(['note.citations']));
  });
});

describe('readAgentNoteOutput — tolerant reader (A-3)', () => {
  it('absent parameters or block ⇒ inherit for both', () => {
    expect(readAgentNoteOutput(undefined)).toEqual({ factLedger: 'inherit', citations: 'inherit' });
    expect(readAgentNoteOutput({ generation: {} })).toEqual({ factLedger: 'inherit', citations: 'inherit' });
  });

  it('reads on / off', () => {
    expect(readAgentNoteOutput({ note: { factLedger: 'off', citations: 'on' } })).toEqual({ factLedger: 'off', citations: 'on' });
  });

  it('anything unreadable ⇒ inherit', () => {
    expect(readAgentNoteOutput({ note: { factLedger: false, citations: 'OFF' } })).toEqual({ factLedger: 'inherit', citations: 'inherit' });
    expect(readAgentNoteOutput({ note: [] })).toEqual({ factLedger: 'inherit', citations: 'inherit' });
  });
});
