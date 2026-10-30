/**
 * TASK-1102 (AC-9) — the sync `generate/assembled` path picks the writing style through the tier
 * chain (`IDnaWritingStyleService.getEffectiveStyleText` → `WritingStyleResolutionService`), the
 * same chain the async harness path uses. A caller-supplied `dna_writing_style_id` no longer
 * selects the profile: it is still ownership-checked (compatibility), and nothing more.
 */
import { ForbiddenException } from '@nestjs/common';
import { VisitTypeService } from '@arcaai/applications';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TextProxyController } from '../text-proxy.controller';

const TENANT = 'tenant-1';
const CALLER = 'doctor-1';

const post = vi.fn();
const cls = { get: vi.fn() };
const contextItems = { findById: vi.fn() };
const dnaReports = { findById: vi.fn() };
const dnaService = { getEffectiveStyleText: vi.fn() };

function controller(): TextProxyController {
  return new TextProxyController(
    { axiosRef: { post } } as never,
    {} as never,
    cls as never,
    contextItems as never,
    {} as never,
    dnaReports as never,
    {} as never,
    {} as never,
    {} as never,
    { getConfigValue: vi.fn().mockReturnValue('http://text.local') } as never,
    undefined, // secretsService
    undefined, // harnessPolicyService
    undefined, // aiModelService
    undefined, // routingPolicies
    undefined, // aiProviderConnectionService
    undefined, // usageLedger
    dnaService as never, // 17: IDnaWritingStyleService
    undefined, // effectiveSettingsService
    new VisitTypeService() as never,
  );
}

const prompt = (): string => post.mock.calls[0]![1].prompt as string;

beforeEach(() => {
  vi.clearAllMocks();
  cls.get.mockImplementation((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: CALLER } : undefined));
  post.mockResolvedValue({ data: { task_id: 't', status: 'completed', content: 'x' } });
  dnaService.getEffectiveStyleText.mockResolvedValue('Chain-resolved voice.');
});

describe('sync DNA path resolves through the tier chain', () => {
  it('applies the chain-resolved style without any dna_writing_style_id', async () => {
    await controller().generateAssembled({ type: 'summary', message: 'transcript' } as never);

    expect(dnaService.getEffectiveStyleText).toHaveBeenCalledWith(CALLER, TENANT);
    expect(prompt()).toContain('Chain-resolved voice.');
  });

  it('passes the consultation when every context item belongs to one (its department joins the chain)', async () => {
    contextItems.findById.mockImplementation(async (id: string) => ({
      id,
      tenantId: TENANT,
      consultationId: 'c-1',
      type: 'TRANSCRIPT',
      content: 'hello',
      version: 1,
    }));

    await controller().generateAssembled({ type: 'summary', context_item_ids: ['ci-1', 'ci-2'] } as never);

    expect(dnaService.getEffectiveStyleText).toHaveBeenCalledWith(CALLER, TENANT, { consultationId: 'c-1' });
  });

  it('a caller-supplied id does not select the profile: the chain does', async () => {
    // An OLDER report the caller owns — still passes the compatibility ownership check.
    dnaReports.findById.mockResolvedValue({ id: 'rep-older', doctorId: CALLER, tenantId: TENANT });

    await controller().generateAssembled({ type: 'summary', message: 'transcript', dna_writing_style_id: 'rep-older' } as never);

    expect(dnaService.getEffectiveStyleText).toHaveBeenCalledTimes(1);
    expect(dnaService.getEffectiveStyleText.mock.calls[0]).not.toContain('rep-older');
    expect(prompt()).toContain('Chain-resolved voice.');
  });

  it('the compatibility ownership check still refuses a foreign id', async () => {
    dnaReports.findById.mockResolvedValue({ id: 'rep-other', doctorId: 'doctor-2', tenantId: TENANT });

    await expect(
      controller().generateAssembled({ type: 'summary', message: 'transcript', dna_writing_style_id: 'rep-other' } as never),
    ).rejects.toThrow(ForbiddenException);
    expect(post).not.toHaveBeenCalled();
  });

  it('DNA is additive: a failing style read without an id generates without style', async () => {
    dnaService.getEffectiveStyleText.mockRejectedValue(new Error('Tenant ID is required'));

    await expect(controller().generateAssembled({ type: 'summary', message: 'transcript' } as never)).resolves.toBeDefined();
    expect(prompt()).not.toContain('style_reference');
  });

  it('no caller identity ⇒ no DNA read', async () => {
    cls.get.mockImplementation((key: string) => (key === 'tenantId' ? TENANT : undefined));

    await controller().generateAssembled({ type: 'summary', message: 'transcript' } as never);

    expect(dnaService.getEffectiveStyleText).not.toHaveBeenCalled();
  });
});
