/**
 * TASK-1094 M9 — the published Test tab can supply `trigger.context.*` variables.
 *
 * Root cause: the plan read only the RAW `compiledConfig.requiredVariables`, which seeded and
 * pre-TASK-983 rows lack, so `case-notes-pre-summary` rendered no field for its nine
 * `trigger.context.*` bindings. The admin response now carries `requiredVariables` (recomputed for
 * older artifacts) and the plan prefers it; each field keeps the path the prompt names.
 */
import { describe, expect, it } from 'vitest';
import { buildInvocationBody, planInvocation, valueKey } from '../invocation-body';

const PATHS = ['trigger.context.safe_age', 'trigger.context.visit_type'];

describe('planInvocation — trigger.context.* (TASK-1094 M9)', () => {
  it('plans a field per path from the response-level requiredVariables when the artifact carries none', () => {
    const plan = planInvocation({
      task: 'TEXT_GENERATION',
      inputSchema: null,
      compiledConfig: { task: 'TEXT_GENERATION' },
      requiredVariables: PATHS,
    });
    expect(plan.contextPaths).toEqual(['context.safe_age', 'context.visit_type']);
    expect(plan.contextLabels).toEqual({ 'context.safe_age': 'trigger.context.safe_age', 'context.visit_type': 'trigger.context.visit_type' });
  });

  it('nests the values under the request context exactly where trigger.context.* reads them', () => {
    const plan = planInvocation({ task: 'TEXT_GENERATION', inputSchema: null, compiledConfig: null, requiredVariables: PATHS });
    const body = buildInvocationBody(plan, { text: '', values: { [valueKey('context', 'context.safe_age')]: '54' }, context: null });
    // TASK-1133: the same value is also sent as the `{{context.safe_age}}` read and the bare variable.
    expect(body).toEqual({ variables: { safe_age: '54' }, context: { context: { safe_age: '54' }, safe_age: '54' } });
  });
});
