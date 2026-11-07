/**
 * BUG-068 — a note pasted on a linked revisit reached the prompt and the model left it out. The
 * pre-summary body points only at the history section, so once a parent fills that section nothing
 * names CASE NOTES. A pasted note with no parent was read, because nothing competed with it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockPromptResolutionService = { resolve: vi.fn() };
const mockPromptTemplateRepository = { findById: vi.fn() };
const mockDnaWritingStyleRepository = { findById: vi.fn(), findByIdWithDecryptedFields: vi.fn() };
const mockDepartmentRepository = { findById: vi.fn() };

const GUIDANCE_MARK = 'CASE NOTES data section';

async function assemble(params: Record<string, unknown>) {
  const { PromptAssemblyService } = await import('../prompt-assembly.service');
  const service = new PromptAssemblyService(
    mockPromptResolutionService as any,
    mockPromptTemplateRepository as any,
    mockDnaWritingStyleRepository as any,
    undefined,
    undefined,
    undefined,
    mockDepartmentRepository as any,
  );
  return service.assemble({
    tenantId: 'tenant-1',
    promptType: 'pre-summary',
    preSummaryVariant: 'dept-free',
    transcript: '',
    ...params,
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPromptResolutionService.resolve.mockResolvedValue({
    template: 'Summarise the prior records for the clinician.',
    promptId: 'template-1',
    resolvedFrom: 'tenant',
  });
});

describe('BUG-068 — pasted case notes beside a linked previous visit', () => {
  it('tells the model the case notes count when a previous visit fills the history', async () => {
    const out = await assemble({ caseNotes: ['Right shoulder pain, 2 weeks'], previousVisits: '2026-10-12 Knee review, Hb 11.2' });

    expect(out.systemPrompt).toContain(GUIDANCE_MARK);
  });

  it('leaves the prompt alone when only case notes are present', async () => {
    const out = await assemble({ caseNotes: ['Right shoulder pain, 2 weeks'] });

    expect(out.systemPrompt).not.toContain(GUIDANCE_MARK);
  });

  it('leaves the prompt alone when only a previous visit is present', async () => {
    const out = await assemble({ previousVisits: '2026-10-12 Knee review, Hb 11.2' });

    expect(out.systemPrompt).not.toContain(GUIDANCE_MARK);
  });
});
