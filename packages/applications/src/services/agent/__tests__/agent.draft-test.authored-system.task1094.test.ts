/**
 * TASK-1094 M10 (OD-5 option 2) — the draft bench marks its system prompt AUTHORED.
 *
 * A bench run carries the agent's own authored instruction and no `system_governance`, so TEXT
 * screened it as an untrusted `system` region and Prompt Guard 2 flagged it (WARN banner). The
 * bench now sends `system_trust: 'authored'`; guardrail then skips only the injection classifier
 * for that region. No system prompt ⇒ no claim.
 */
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentDraftTestService } from '../agent-draft-test.service';
import { TextRequestEnrichmentService } from '../../text-request/text-request-enrichment.service';

const TENANT = '11111111-1111-1111-1111-111111111111';

describe('AgentDraftTestService — authored system trust (TASK-1094 M10)', () => {
  const post = vi.fn();
  const httpService = { axiosRef: { post, get: vi.fn() } };
  const configService = { get: vi.fn(() => 'http://text.test') };
  const cls = { get: vi.fn(() => TENANT) };
  const transport = () =>
    new AgentDraftTestService(cls as never, httpService as never, configService as never, undefined as never, undefined as never, undefined as never, undefined as never);
  const sentBody = () => post.mock.calls.at(-1)?.[1] as Record<string, unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    configService.get.mockReturnValue('http://text.test');
    post.mockImplementation(async () => ({ data: Readable.from(['data: {"generation_id":"task-1"}\n\n']) }));
  });

  it('sends `system_trust: authored` alongside the system prompt', async () => {
    await transport().submit({ tenantId: TENANT, prompt: 'p', systemPrompt: 'You are a scribe.', provider: 'lm-studio', model: 'gemma' });
    expect(sentBody()).toMatchObject({ system_prompt: 'You are a scribe.', system_trust: 'authored' });
    expect(sentBody()).not.toHaveProperty('system_governance');
  });

  it('sends no trust claim when there is no system prompt', async () => {
    await transport().submit({ tenantId: TENANT, prompt: 'p', systemPrompt: null, provider: 'lm-studio', model: 'gemma' });
    expect(sentBody()).not.toHaveProperty('system_trust');
  });

  it('keeps the claim through the REAL enrichment (which strips caller-supplied trust)', async () => {
    const wired = new AgentDraftTestService(
      cls as never,
      httpService as never,
      configService as never,
      undefined as never,
      new TextRequestEnrichmentService({ get: vi.fn().mockReturnValue(TENANT) } as never, undefined, undefined) as never,
      undefined as never,
      undefined as never,
    );
    await wired.submit({ tenantId: TENANT, prompt: 'p', systemPrompt: 'You are a scribe.', provider: 'lm-studio', model: 'gemma' });
    expect(sentBody()).toMatchObject({ system_prompt: 'You are a scribe.', system_trust: 'authored' });
  });
});
