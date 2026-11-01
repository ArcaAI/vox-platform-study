/**
 * TASK-1115 T1 (AC-1, AC-10) — the `userIdentity` marker's two optional NAME fields.
 *
 * Owner decision OQ-1: the marker may name a `firstNameField` and a `lastNameField`, each a
 * `string` property of the SAME STRUCTURED / ONE kind that carries the staff id. They are a
 * mapping declaration like `field` itself: the publish gate must refuse a name field that cannot
 * be located, and a marker WITHOUT them must derive to exactly the binding it did before, so
 * every frozen agent / workflow artifact keeps its checksum.
 */
import { describe, expect, it } from 'vitest';
import {
  contextSchemaDefinitionProblems,
  openBindingsFromDefinition,
  payloadSchemaFromDefinition,
  userIdentityBindingFromDefinition,
  userIdentityBindingFromMarker,
} from '../context-schema-definition';

function structuredKind(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: 'context',
    label: 'Consultation Context',
    primitive: 'STRUCTURED',
    phiClass: 'NON_PHI',
    cardinality: 'ONE',
    lifecycle: 'PRE',
    producedBy: ['CLIENT'],
    fields: {
      type: 'object',
      properties: {
        consultant_id: { type: 'string' },
        consultant_first_name: { type: 'string' },
        consultant_last_name: { type: 'string' },
        attachment_count: { type: 'number' },
      },
    },
    ...overrides,
  };
}

function definition(...kinds: Record<string, unknown>[]): Record<string, unknown> {
  return { schemaVersion: '1.0', kinds };
}

const FULL_MARKER = { field: 'consultant_id', firstNameField: 'consultant_first_name', lastNameField: 'consultant_last_name' };

describe('contextSchemaDefinitionProblems — userIdentity name fields (AC-1)', () => {
  it('ACCEPTS both name fields naming string properties of the same kind', () => {
    expect(contextSchemaDefinitionProblems(definition(structuredKind({ userIdentity: FULL_MARKER })))).toEqual([]);
  });

  it('ACCEPTS either name field on its own (both are optional)', () => {
    expect(
      contextSchemaDefinitionProblems(
        definition(structuredKind({ userIdentity: { field: 'consultant_id', firstNameField: 'consultant_first_name' } })),
      ),
    ).toEqual([]);
    expect(
      contextSchemaDefinitionProblems(
        definition(structuredKind({ userIdentity: { field: 'consultant_id', lastNameField: 'consultant_last_name' } })),
      ),
    ).toEqual([]);
  });

  it('REJECTS a name field naming a property the kind does not declare', () => {
    const problems = contextSchemaDefinitionProblems(
      definition(structuredKind({ userIdentity: { field: 'consultant_id', firstNameField: 'given_name' } })),
    ).join(' ');
    expect(problems).toMatch(/userIdentity\.firstNameField/);
    expect(problems).toMatch(/given_name/);
  });

  it('REJECTS a name field naming a non-string property', () => {
    const problems = contextSchemaDefinitionProblems(
      definition(structuredKind({ userIdentity: { field: 'consultant_id', lastNameField: 'attachment_count' } })),
    ).join(' ');
    expect(problems).toMatch(/userIdentity\.lastNameField/);
    expect(problems).toMatch(/string/);
  });

  it('REJECTS a name field that is not a non-empty string', () => {
    for (const bad of ['', '   ', 42, null, { field: 'x' }]) {
      const problems = contextSchemaDefinitionProblems(
        definition(structuredKind({ userIdentity: { field: 'consultant_id', firstNameField: bad } })),
      ).join(' ');
      expect(problems, JSON.stringify(bad)).toMatch(/userIdentity\.firstNameField/);
    }
  });

  it('REJECTS a name field equal to the staff-id `field`', () => {
    const problems = contextSchemaDefinitionProblems(
      definition(structuredKind({ userIdentity: { field: 'consultant_id', firstNameField: 'consultant_id' } })),
    ).join(' ');
    expect(problems).toMatch(/userIdentity\.firstNameField/);
    expect(problems).toMatch(/consultant_id/);
  });

  it('REJECTS firstNameField and lastNameField naming the same property', () => {
    const problems = contextSchemaDefinitionProblems(
      definition(
        structuredKind({ userIdentity: { field: 'consultant_id', firstNameField: 'consultant_first_name', lastNameField: 'consultant_first_name' } }),
      ),
    ).join(' ');
    expect(problems).toMatch(/userIdentity\.lastNameField/);
  });

  it('still REJECTS an unknown key beside the name fields (fail-closed shape)', () => {
    const problems = contextSchemaDefinitionProblems(
      definition(structuredKind({ userIdentity: { ...FULL_MARKER, displayNameField: 'consultant_first_name' } })),
    ).join(' ');
    expect(problems).toMatch(/unknown key `displayNameField`/);
  });

  it('leaves the patientDisplay sibling marker untouched', () => {
    expect(
      contextSchemaDefinitionProblems(
        definition(
          structuredKind({
            userIdentity: FULL_MARKER,
            fields: {
              type: 'object',
              properties: {
                consultant_id: { type: 'string' },
                consultant_first_name: { type: 'string' },
                consultant_last_name: { type: 'string' },
                patient_name: { type: 'string' },
              },
            },
            patientDisplay: { field: 'patient_name' },
          }),
        ),
      ),
    ).toEqual([]);
  });
});

describe('the derived binding (AC-1, AC-10)', () => {
  it('carries both name fields when declared', () => {
    expect(userIdentityBindingFromDefinition(definition(structuredKind({ userIdentity: FULL_MARKER })))).toEqual({
      kindKey: 'context',
      field: 'consultant_id',
      firstNameField: 'consultant_first_name',
      lastNameField: 'consultant_last_name',
    });
  });

  it('carries only the declared one when one is declared', () => {
    const binding = userIdentityBindingFromDefinition(
      definition(structuredKind({ userIdentity: { field: 'consultant_id', lastNameField: 'consultant_last_name' } })),
    );
    expect(binding).toEqual({ kindKey: 'context', field: 'consultant_id', lastNameField: 'consultant_last_name' });
    expect(Object.keys(binding!)).not.toContain('firstNameField');
  });

  it('is BYTE-IDENTICAL to the TASK-950 binding when no name field is declared', () => {
    const binding = userIdentityBindingFromDefinition(definition(structuredKind({ userIdentity: { field: 'consultant_id' } })));
    expect(JSON.stringify(binding)).toBe(JSON.stringify({ kindKey: 'context', field: 'consultant_id' }));
  });

  it('openBindingsFromDefinition restates the same binding, name fields included', () => {
    const def = definition(structuredKind({ userIdentity: FULL_MARKER }));
    expect(openBindingsFromDefinition(def).userIdentity).toEqual(userIdentityBindingFromDefinition(def));
  });

  it('openBindingsFromDefinition stays byte-identical without name fields', () => {
    const bindings = openBindingsFromDefinition(definition(structuredKind({ userIdentity: { field: 'consultant_id' } })));
    expect(JSON.stringify(bindings)).toBe(JSON.stringify({ userIdentity: { kindKey: 'context', field: 'consultant_id' } }));
  });

  it('does not change the payload schema', () => {
    expect(payloadSchemaFromDefinition(definition(structuredKind({ userIdentity: FULL_MARKER })))).toEqual(
      payloadSchemaFromDefinition(definition(structuredKind())),
    );
  });
});

describe('userIdentityBindingFromMarker — reading a FROZEN binding back (agent / workflow planes)', () => {
  it('reads kindKey + field + the optional name fields', () => {
    expect(userIdentityBindingFromMarker({ kindKey: 'context', field: 'consultant_id', firstNameField: 'a', lastNameField: 'b' })).toEqual({
      kindKey: 'context',
      field: 'consultant_id',
      firstNameField: 'a',
      lastNameField: 'b',
    });
  });

  it('omits a malformed name field rather than failing the binding', () => {
    expect(userIdentityBindingFromMarker({ kindKey: 'context', field: 'consultant_id', firstNameField: '', lastNameField: 7 })).toEqual({
      kindKey: 'context',
      field: 'consultant_id',
    });
  });

  it('answers null for a malformed core binding, as before', () => {
    expect(userIdentityBindingFromMarker(undefined)).toBeNull();
    expect(userIdentityBindingFromMarker([])).toBeNull();
    expect(userIdentityBindingFromMarker({ kindKey: '', field: 'x' })).toBeNull();
    expect(userIdentityBindingFromMarker({ kindKey: 'context' })).toBeNull();
  });
});
