/**
 * TASK-1088 — the ingest's `nodeId` is persisted (on `_metadata`, no new column) and projected on
 * the step response, so the run rollup can name the authored graph node of each step.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSessionKind, AgentStepStatus, AgentStepType, AgentTrajectoryStepFactory } from '@arcaai/domains';

import { AgentTrajectoryService } from '../agent-trajectory.service';
import { AgentTrajectoryDtoMapper } from '../agent-trajectory.dto.mapper';
import type { CreateAgentTrajectoryStepInput } from '../dto';

const repository = { createMany: vi.fn(), findAll: vi.fn(), delete: vi.fn(), listSessionSummaries: vi.fn() };
const cls = { get: vi.fn().mockReturnValue(undefined), set: vi.fn() };
const makeService = () => new AgentTrajectoryService(repository as never, { emit: vi.fn() } as never, cls as never);

function step(overrides: Partial<CreateAgentTrajectoryStepInput> = {}): CreateAgentTrajectoryStepInput {
  return {
    tenantId: 'tenant-1',
    sessionKind: AgentSessionKind.HARNESS_DOC,
    sessionId: 'wf-1',
    runId: 'run-1',
    seq: 0,
    stepType: AgentStepType.PHASE,
    name: 'core.agent',
    status: AgentStepStatus.OK,
    startedAt: new Date('2026-10-21T10:00:00.000Z'),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  repository.createMany.mockResolvedValue({ count: 2 });
});

describe('TASK-1088 step nodeId', () => {
  it('recordSteps persists the ingest nodeId on each entity _metadata', async () => {
    await makeService().recordSteps([step({ seq: 0, nodeId: 'n-a' }), step({ seq: 1, nodeId: null })]);
    const entities = repository.createMany.mock.calls[0][0];
    expect(entities[0].metaData).toEqual({ nodeId: 'n-a' });
    expect(entities[1].metaData?.nodeId).toBeUndefined();
  });

  it('the step response projects nodeId from _metadata, null when absent', () => {
    const withId = AgentTrajectoryStepFactory.CreateStep({ ...step(), metaData: { nodeId: 'n-a' } } as never);
    const without = AgentTrajectoryStepFactory.CreateStep(step() as never);
    expect(AgentTrajectoryDtoMapper.toStepResponse(withId).nodeId).toBe('n-a');
    expect(AgentTrajectoryDtoMapper.toStepResponse(without).nodeId).toBeNull();
  });
});
