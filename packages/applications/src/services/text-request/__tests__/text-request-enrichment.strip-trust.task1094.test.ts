/** TASK-1094 M10 — `system_trust` is a draft-bench claim only; live egress never carries it. */
import { describe, expect, it, vi } from 'vitest';
import type { ClsService } from 'nestjs-cls';
import type { IActiveUserContext } from '../../../interfaces';
import { TextRequestEnrichmentService } from '../text-request-enrichment.service';

const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? 'tenant-a' : undefined)) } as unknown as ClsService<IActiveUserContext>;

describe('applyEgressSafety — system_trust (TASK-1094)', () => {
  it('drops a body-supplied system_trust', async () => {
    const body = await new TextRequestEnrichmentService(cls).applyEgressSafety({ prompt: 'p', provider: 'lm-studio', system_prompt: 's', system_trust: 'authored' });
    expect(body).not.toHaveProperty('system_trust');
  });
});
