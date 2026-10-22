/**
 * TASK-1094 M9 — the ADMIN agent response carries `requiredVariables`.
 *
 * Root cause: the console's published Test tab planned its per-variable fields from the RAW
 * `compiledConfig.requiredVariables`, a key only `compile()` (TASK-983 and later) stamps. Seeded
 * rows and rows published earlier lack it, so an agent like `case-notes-pre-summary` (nine
 * `{ path: "trigger.context.*" }` bindings) rendered NO fields and could not be run. The business
 * summary already recomputes the list for such rows; the admin response now does the same.
 */
import { describe, expect, it } from 'vitest';
import { AgentDtoMapper } from '../agent.dto.mapper';

function entity(compiledConfig: Record<string, unknown> | null) {
  return {
    id: 'a-1',
    tenantId: 't',
    slug: 'case-notes-pre-summary',
    name: 'Pre-summary',
    task: 'TEXT_GENERATION',
    versionNumber: 1,
    status: 'PUBLISHED',
    isActive: true,
    instruction: { variables: { safe_age: { path: 'trigger.context.safe_age' }, visit_type: { path: 'trigger.context.visit_type' } } },
    compiledConfig,
    tags: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as never;
}

describe('AgentDtoMapper.toResponse — requiredVariables (TASK-1094 M9)', () => {
  it('recomputes the list for a published row whose artifact predates the stamp', () => {
    const response = AgentDtoMapper.toResponse(entity({ task: 'TEXT_GENERATION', resolvedPrompt: { systemPrompt: 'Age {{context.safe_age | default("")}}' } }));
    expect(response.requiredVariables).toEqual(['trigger.context.safe_age', 'trigger.context.visit_type']);
  });

  it('serves the frozen list verbatim when publish stamped one', () => {
    expect(AgentDtoMapper.toResponse(entity({ requiredVariables: ['x'] })).requiredVariables).toEqual(['x']);
  });

  it('is empty for a draft (no artifact)', () => {
    expect(AgentDtoMapper.toResponse(entity(null)).requiredVariables).toEqual([]);
  });
});
