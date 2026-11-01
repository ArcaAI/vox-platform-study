/**
 * TASK-1104 OD-2 (revised) / PB-2 — the `patientDisplay: { field }` kind marker.
 *
 * It names the property of a client-declared kind that carries the patient's DISPLAY name, so the
 * notification producer can copy it into the Vault-encrypted inbox body. Same grammar and the same
 * guarantees as the TASK-951 open-time markers: a singleton role, only on a STRUCTURED / ONE kind,
 * pointing at a declared `string` property; it changes no payload contract and is ADDITIVE in the
 * definition diff.
 */
import { describe, expect, it } from 'vitest';
import { contextSchemaDefinitionProblems, openBindingsFromDefinition, payloadSchemaFromDefinition } from '../context-schema-definition';
import { classifyDefinitionChange } from '../definition-diff';

function definition(...kinds: Record<string, unknown>[]): Record<string, unknown> {
  return { schemaVersion: '1.0', kinds };
}

function encounter(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: 'encounter',
    label: 'Encounter',
    primitive: 'STRUCTURED',
    phiClass: 'PHI',
    cardinality: 'ONE',
    lifecycle: 'PRE',
    producedBy: ['CLIENT'],
    fields: {
      type: 'object',
      properties: {
        doctor_id: { type: 'string' },
        patient_name: { type: 'string', maxLength: 200 },
        age: { type: 'number' },
      },
    },
    ...overrides,
  };
}

describe('patientDisplay — the grammar', () => {
  it('is accepted on a STRUCTURED / ONE kind naming a declared string property', () => {
    expect(contextSchemaDefinitionProblems(definition(encounter({ patientDisplay: { field: 'patient_name' } })))).toEqual([]);
  });

  it('only on a STRUCTURED kind with cardinality ONE', () => {
    const problems = contextSchemaDefinitionProblems(definition(encounter({ cardinality: 'MANY', patientDisplay: { field: 'patient_name' } })));
    expect(problems).toContain('definition.kinds[0].patientDisplay is only allowed on a kind with cardinality ONE (this kind is `MANY`)');

    const text = contextSchemaDefinitionProblems(
      definition({
        key: 'note',
        label: 'Note',
        primitive: 'TEXT',
        phiClass: 'PHI',
        cardinality: 'ONE',
        lifecycle: 'PRE',
        producedBy: ['CLIENT'],
        patientDisplay: { field: 'x' },
      }),
    );
    expect(text).toContain('definition.kinds[0].patientDisplay is only allowed on a STRUCTURED kind (this kind is `TEXT`)');
  });

  it('the field must be a declared property of type string', () => {
    expect(contextSchemaDefinitionProblems(definition(encounter({ patientDisplay: { field: 'nickname' } })))).toContain(
      'definition.kinds[0].patientDisplay.field `nickname` names a property that `fields.properties` does not declare',
    );
    expect(contextSchemaDefinitionProblems(definition(encounter({ patientDisplay: { field: 'age' } })))).toContain(
      'definition.kinds[0].patientDisplay.field `age` must name a property of type `string`',
    );
  });

  it('carries only `field`', () => {
    expect(contextSchemaDefinitionProblems(definition(encounter({ patientDisplay: { field: 'patient_name', by: 'name' } })))).toContain(
      'definition.kinds[0].patientDisplay: unknown key `by`',
    );
    expect(contextSchemaDefinitionProblems(definition(encounter({ patientDisplay: 'patient_name' })))).toContain(
      'definition.kinds[0].patientDisplay must be a JSON object when present',
    );
  });

  it('is a SINGLETON role: two kinds declaring it is a definition-level problem naming both', () => {
    const second = encounter({ key: 'demographics', patientDisplay: { field: 'patient_name' } });
    expect(contextSchemaDefinitionProblems(definition(encounter({ patientDisplay: { field: 'patient_name' } }), second))).toContain(
      'definition: at most one kind may declare `patientDisplay`; 2 do (`encounter`, `demographics`)',
    );
  });
});

describe('patientDisplay — the derivations', () => {
  it('openBindingsFromDefinition reads it as a { kindKey, field } binding', () => {
    expect(openBindingsFromDefinition(definition(encounter({ patientDisplay: { field: 'patient_name' } })))).toEqual({
      patientDisplay: { kindKey: 'encounter', field: 'patient_name' },
    });
  });

  it('is ABSENT when undeclared — never null', () => {
    const bindings = openBindingsFromDefinition(definition(encounter({ userIdentity: { field: 'doctor_id' } })));
    expect(bindings).not.toHaveProperty('patientDisplay');
  });

  it('changes no payload contract', () => {
    expect(payloadSchemaFromDefinition(definition(encounter({ patientDisplay: { field: 'patient_name' } })))).toEqual(
      payloadSchemaFromDefinition(definition(encounter())),
    );
  });

  it('adding, moving or removing it is ADDITIVE in the definition diff', () => {
    const without = definition(encounter());
    const withMarker = definition(encounter({ patientDisplay: { field: 'patient_name' } }));
    const moved = definition(encounter({ patientDisplay: { field: 'doctor_id' } }));

    expect(classifyDefinitionChange(without, withMarker).classification).toBe('ADDITIVE');
    expect(classifyDefinitionChange(withMarker, moved).classification).toBe('ADDITIVE');
    expect(classifyDefinitionChange(withMarker, without).classification).toBe('ADDITIVE');
  });
});
