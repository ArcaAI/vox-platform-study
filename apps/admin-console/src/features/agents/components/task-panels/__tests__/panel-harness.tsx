/**
 * TASK-1114 W2 — shared harness for the task-panel tests: an agent row, and the studio side of the
 * frozen slot (registerRun / registerStop / onTrace / onRunningChange / startLiveRun) as spies.
 */
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { Agent } from '../../../api/types';
import { TaskTestPanel } from '../task-test-panel';
import type { LiveRunOutcome, TaskTestTarget } from '../types';

export function agentRow(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-1',
    tenantId: 'tnt-1',
    slug: 'consult-agent',
    name: 'Consult agent',
    description: null,
    task: 'SPEECH_TO_TEXT',
    versionNumber: 2,
    parentVersionId: null,
    sourceAgentId: null,
    sourceTenantId: null,
    sourceSlug: null,
    sourceVersionNumber: null,
    status: 'DRAFT',
    isActive: false,
    modelId: 'm-1',
    contextSchemaId: null,
    contextSchemaVersionNumber: null,
    modelSlug: 'model-a',
    fallbacks: [],
    instruction: null,
    parameters: {},
    inputSchema: null,
    outputSchema: null,
    tools: null,
    compiledConfig: null,
    compiledConfigChecksum: null,
    validationReport: null,
    validatedAt: null,
    publishedAt: null,
    deprecatedAt: null,
    resourceStatus: 'ENABLED',
    tags: [],
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
    createdBy: null,
    updatedBy: null,
    version: 1,
    ...overrides,
  } as Agent;
}

export function renderPanel(
  agent: Agent,
  target: TaskTestTarget = 'draft',
  startLiveRun?: (body: Record<string, unknown>, signal: AbortSignal) => Promise<LiveRunOutcome>,
) {
  const props = {
    registerRun: vi.fn<(run: (() => void) | null) => void>(),
    registerStop: vi.fn<(stop: (() => void) | null) => void>(),
    onTrace: vi.fn(),
    onRunningChange: vi.fn<(running: boolean) => void>(),
    startLiveRun: vi.fn(startLiveRun ?? (async () => ({ runId: 'run-1', status: 'COMPLETED' as const, output: null }))),
  };
  const view = renderWithProviders(<TaskTestPanel agent={agent} target={target} {...props} />);
  return {
    ...view,
    props,
    /** The run the panel registered last (`null` while it cannot run). */
    currentRun: () => props.registerRun.mock.calls.at(-1)?.[0] ?? null,
    currentStop: () => props.registerStop.mock.calls.at(-1)?.[0] ?? null,
    run: async () => {
      const run = props.registerRun.mock.calls.at(-1)?.[0];
      if (!run) throw new Error('The panel registered no run.');
      await act(async () => run());
    },
  };
}
