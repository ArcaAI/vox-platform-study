/**
 * TASK-1166 AC-E2 — the reason a platform admin gives for a cross-tenant write reaches the service:
 * in the PUT body (`reason`) and on the DELETE query string (`?reason=`, a DELETE carries no body).
 * Whether a reason is REQUIRED is the service's rule; the controller only carries it.
 */
import { describe, expect, it, vi } from 'vitest';
import { ProviderConnectionController } from '../ai-provider-connection.controller';

const SUPER = { roles: ['SUPER_ADMIN'], tenantId: '00000000-0000-0000-0000-000000000000' };
const REASON = 'Rotating the vendor account after a key leak';

function makeController() {
  const service = { upsertRow: vi.fn(), deleteRow: vi.fn() };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? SUPER : undefined)) };
  const controller = new ProviderConnectionController(service as never, { test: vi.fn() } as never, cls as never, {} as never);
  return { controller, service };
}

describe('ProviderConnectionController — governance reason (TASK-1166)', () => {
  it('DELETE forwards ?reason to the service', async () => {
    const { controller, service } = makeController();
    await controller.remove('llm', 'bedrock', 't1', REASON);
    expect(service.deleteRow).toHaveBeenCalledWith('llm', 'bedrock', 't1', undefined, REASON);
  });

  it('DELETE without a reason forwards undefined (the service decides whether one is required)', async () => {
    const { controller, service } = makeController();
    await controller.remove('llm', 'bedrock', 't1');
    expect(service.deleteRow).toHaveBeenCalledWith('llm', 'bedrock', 't1', undefined, undefined);
  });

  it('PUT forwards the body reason inside the DTO', async () => {
    const { controller, service } = makeController();
    await controller.upsert('llm', 'bedrock', { name: 'x', reason: REASON } as never, 4, 't1');
    expect(service.upsertRow).toHaveBeenCalledWith('llm', 'bedrock', expect.objectContaining({ reason: REASON, expectedVersion: 4 }), 't1');
  });
});
