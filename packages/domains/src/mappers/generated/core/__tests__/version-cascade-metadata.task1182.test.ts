/**
 * TASK-1182 Phase C (P-18) — the version cascade records its provenance on the EXISTING `_metadata`
 * column of `Agent` and `WorkflowDefinition` (no schema change). Neither entity surfaced that column,
 * so a provenance write was silently dropped and a retry could not find what it had already made
 * (P-13b). Pinned here: the value is read up, a change is tracked, and it is written down.
 */
import { describe, expect, it } from 'vitest';
import { AgentEntityMapper } from '../AgentEntityMapper';
import { WorkflowDefinitionEntityMapper } from '../WorkflowDefinitionEntityMapper';

const provenance = { versionCascade: { key: 'prompt__t__tpl__v7', cause: 'prompt-approved' } };

describe('Agent / WorkflowDefinition `_metadata` round-trip (TASK-1182 P-18)', () => {
  it.each([
    ['Agent', AgentEntityMapper.getInstance()],
    ['WorkflowDefinition', WorkflowDefinitionEntityMapper.getInstance()],
  ] as const)('%s: read up, change-tracked and written down', (_name, mapper) => {
    const entity = (mapper as unknown as { toDomainEntity: (row: unknown) => Record<string, unknown> }).toDomainEntity({
      id: 'row-1',
      tenantId: 't-1',
      slug: 's',
      versionNumber: 1,
      graph: { nodes: [], edges: [] },
      metaData: { kept: true },
      version: 3,
    });
    expect(entity.metaData).toEqual({ kept: true });

    entity.metaData = { kept: true, ...provenance };
    const changes = (mapper as unknown as { toPersistenceChanges: (e: unknown) => Record<string, unknown> }).toPersistenceChanges(entity);
    expect(changes.metaData).toEqual({ kept: true, ...provenance });
  });
});
