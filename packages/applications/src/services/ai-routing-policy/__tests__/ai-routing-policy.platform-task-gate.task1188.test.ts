/**
 * TASK-1188 Phase 2 follow-up — `AiRoutingPolicyService.openPlatformTaskGate` fails CLOSED when the
 * engine repository is not wired. It used to answer `null`, which every platform-task resolver read
 * as "admit every model"; the 503 `ELIGIBILITY_GATE_UNAVAILABLE` now refuses instead.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { AiRoutingPolicyService } from '../ai-routing-policy.service';

const cls = { get: vi.fn(), set: vi.fn(), run: vi.fn(async (fn: () => Promise<unknown>) => fn()) };

function makeService(engineRepository?: unknown) {
  return new AiRoutingPolicyService(
    {} as any,
    { findAll: vi.fn(async () => []) } as any,
    {} as any,
    {} as any,
    { baseClient: {} } as any,
    {} as any,
    { emit: vi.fn() } as any,
    cls as any,
    undefined,
    engineRepository as any,
  );
}

describe('TASK-1188 AiRoutingPolicyService.openPlatformTaskGate', () => {
  it('unwired engine repository: 503 ELIGIBILITY_GATE_UNAVAILABLE, never a permissive gate', async () => {
    const error = await makeService()
      .openPlatformTaskGate()
      .catch((e: unknown) => e);
    expect((error as { getStatus(): number }).getStatus()).toBe(503);
    expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'ELIGIBILITY_GATE_UNAVAILABLE' });
  });

  it('wired: a platform-task gate that checks engine registration', async () => {
    const gate = await makeService({ findByConnectionIds: vi.fn(async () => []) }).openPlatformTaskGate();
    expect(gate).toMatchObject({ mode: 'platform-task' });
  });
});
