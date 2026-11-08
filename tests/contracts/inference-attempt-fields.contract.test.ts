import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getMetadataStorage } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { AiDeploymentKind } from '../../packages/domains/src/enums/generated/AiDeploymentKind';

import { InferenceAttemptItemRequest } from '../../packages/applications/src/services/ai-inference-attempt/dto/inference-attempt.dto';
import * as constants from '../../packages/applications/src/services/ai-inference-attempt/inference-attempt.constants';

/**
 * TASK-1150 C-6: one field list across the Prisma model, the gateway DTO and the Python emitter
 * (`packages/py-obs/tests/test_inference_attempt.py` reads this same fixture). AC-30 hangs on it:
 * a field that could hold clinical content has to get past this list first.
 */
const fixture = JSON.parse(readFileSync(path.resolve(__dirname, './inference-attempt-fields.fixture.json'), 'utf8')) as {
  required: string[];
  optional: string[];
  /** Optional on the DTO, stored in `_metadata` rather than a column. */
  metadataFields: string[];
  maxBatch: number;
  computeSources: string[];
  candidateKinds: string[];
  statuses: string[];
  localities: string[];
  fundingTiers: string[];
  deployments: string[];
  patterns: Record<string, string>;
  bannedFieldFragments: string[];
};
const FIELDS = [...fixture.required, ...fixture.optional];

function dtoMetadata() {
  return getMetadataStorage().getTargetValidationMetadatas(InferenceAttemptItemRequest, '', false, false);
}

/** The columns of `AiInferenceAttempt` that a row carries, read from the schema file. */
function prismaColumns(): Map<string, boolean> {
  const schema = readFileSync(path.resolve(__dirname, '../../packages/database/src/prisma/db_main/ai-inference-attempt.prisma'), 'utf8');
  const body = schema.slice(schema.indexOf('model AiInferenceAttempt {'));
  const house = new Set(['metaData', 'version', 'id', 'tenantId', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt']);
  const columns = new Map<string, boolean>();
  for (const match of body.matchAll(/^ {2}(\w+)\s+(\w+)(\?)?/gm)) {
    if (!house.has(match[1])) columns.set(match[1], match[3] !== '?');
  }
  return columns;
}

describe('inference attempt fields (fixture parity)', () => {
  it('the constants list is the fixture list', () => {
    expect([...constants.INFERENCE_ATTEMPT_FIELDS].sort()).toEqual([...FIELDS].sort());
  });

  it('the DTO declares exactly these fields', () => {
    expect([...new Set(dtoMetadata().map((m) => m.propertyName))].sort()).toEqual([...FIELDS, ...fixture.metadataFields].sort());
  });

  it('the metadata list is the fixture list', () => {
    expect([...constants.INFERENCE_ATTEMPT_METADATA_FIELDS].sort()).toEqual([...fixture.metadataFields].sort());
  });

  it('the DTO marks optional exactly what the fixture does', () => {
    const conditional = new Set(dtoMetadata().filter((m) => m.type === 'conditionalValidation').map((m) => m.propertyName));
    expect([...conditional].sort()).toEqual([...fixture.optional, ...fixture.metadataFields].sort());
  });

  it('the Prisma model holds exactly these columns, with the same nullability', () => {
    const columns = prismaColumns();
    expect([...columns.keys()].sort()).toEqual([...FIELDS].sort());
    for (const field of fixture.required) expect(columns.get(field), field).toBe(true);
    for (const field of fixture.optional) expect(columns.get(field), field).toBe(false);
  });

  it('no field name suggests clinical content or a URL (AC-30)', () => {
    for (const field of [...FIELDS, ...fixture.metadataFields]) {
      for (const banned of fixture.bannedFieldFragments) {
        expect(field.toLowerCase().includes(banned), `${field} contains ${banned}`).toBe(false);
      }
    }
  });

  it('the vocabularies and patterns match', () => {
    expect(constants.INFERENCE_ATTEMPT_MAX_BATCH).toBe(fixture.maxBatch);
    expect([...constants.INFERENCE_COMPUTE_SOURCES]).toEqual(fixture.computeSources);
    expect([...constants.INFERENCE_CANDIDATE_KINDS]).toEqual(fixture.candidateKinds);
    expect([...constants.INFERENCE_ATTEMPT_STATUSES]).toEqual(fixture.statuses);
    expect([...constants.INFERENCE_LOCALITIES]).toEqual(fixture.localities);
    expect([...constants.INFERENCE_FUNDING_TIERS]).toEqual(fixture.fundingTiers);
    expect(Object.values(AiDeploymentKind).sort()).toEqual([...fixture.deployments].sort());
    expect({
      identifier: constants.INFERENCE_IDENTIFIER_PATTERN,
      token: constants.INFERENCE_TOKEN_PATTERN,
      model: constants.INFERENCE_MODEL_PATTERN,
      errorClass: constants.INFERENCE_ERROR_CLASS_PATTERN,
      host: constants.INFERENCE_HOST_PATTERN,
      traceId: constants.INFERENCE_TRACE_ID_PATTERN,
      spanId: constants.INFERENCE_SPAN_ID_PATTERN,
      agentSlug: constants.INFERENCE_AGENT_SLUG_PATTERN,
    }).toEqual(fixture.patterns);
  });
});
