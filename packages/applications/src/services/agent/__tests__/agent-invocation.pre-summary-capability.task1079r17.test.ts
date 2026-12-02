/**
 * TASK-1079 r17 (lane G, owner decision D16) — the recorded-allergy guard follows the agent's
 * CAPABILITY, not only the platform slug: `ResolvedAgent.capabilities` carries the `capability:*` tags,
 * `isPreSummaryAgent` is true for the slug allow-list OR `pre-summary`, so a department-specific
 * pre-summary agent is guarded, and so is `?mode=stream` (released line by line, guarded — TASK-1091).
 */
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent } from '@arcaai/types';
import { AGENT_IO_DEFAULTS } from '@arcaai/workflow-contract';
import { AgentTask, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AgentInvocationService } from '../agent-invocation.service';
import { AgentResolverService } from '../agent-resolver.service';
import { isPreSummaryAgent } from '../pre-summary-agents';
import { admittingTextResolver } from '../../ai-model/__tests__/permissive-model-gate';

const TENANT = '50000000-0000-0000-0000-000000000001';
const post = vi.fn();
const httpService = { axiosRef: { post } } as never;
const configService = { get: vi.fn().mockReturnValue('http://text.test') } as never;
const enrichment = {
  applyTextRuntimeProfile: vi.fn().mockResolvedValue(undefined),
  applyTenantProviderOverrides: vi.fn().mockResolvedValue(undefined),
} as never;
const service = () => new AgentInvocationService(httpService, configService, enrichment, undefined, undefined, undefined, undefined, undefined, admittingTextResolver() as never);

const SYSTEM = 'Summarise the prior record for {{current_department}}. Records: {{formatted_previous_visits}}';
function agent(slug: string, capabilities?: string[]): ResolvedAgent {
  return {
    agentId: 'a1',
    agentVersionId: 'a1',
    slug,
    versionNumber: 1,
    task: 'TEXT_GENERATION',
    tenantId: TENANT,
    source: 'tenant',
    ...(capabilities ? { capabilities } : {}),
    compiledConfig: {
      task: 'TEXT_GENERATION',
      service: 'llm',
      model: { id: 'm1', slug: 'gemma', provider: 'lm-studio', taskType: 'TEXT_GENERATION', wireModelId: 'gemma-wire' },
      fallbacks: [],
      instruction: { systemPrompt: SYSTEM },
      resolvedPrompt: { source: 'inline', content: SYSTEM },
      parameters: {},
      inputSchema: AGENT_IO_DEFAULTS.TEXT_GENERATION.inputSchema,
      outputSchema: { type: 'object' },
      tools: [],
    },
    models: [],
  } as unknown as ResolvedAgent;
}

const NKA = '## Allergies\n- No known allergies documented\n\n## Active problems\n- Fever.';
const RECORD = '2025-11-14 (General Medicine): Fever for two days. Allergy: penicillin (rash). Paracetamol given.';
const input = { text: 'Summarise.', variables: { current_department: 'Dermatology', formatted_previous_visits: RECORD } };

/** sse_starlette frames with CRLF, one token per `chunk` frame, then the terminal `done` frame. */
function sseFrames(parts: string[]): Buffer[] {
  const frames = [
    `id: g1:0\r\nevent: meta\r\ndata: ${JSON.stringify({ type: 'meta', data: { provider: 'lm-studio' } })}\r\n\r\n`,
    ...parts.map((content, i) => `id: g1:${i + 1}\r\nevent: chunk\r\ndata: ${JSON.stringify({ type: 'chunk', content })}\r\n\r\n`),
    `id: g1:${parts.length + 1}\r\nevent: done\r\ndata: ${JSON.stringify({ type: 'done', data: { usage: { prompt_tokens: 5, completion_tokens: 7 } } })}\r\n\r\n`,
  ];
  return frames.map((frame) => Buffer.from(frame, 'utf-8'));
}

async function drain(stream: Readable): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += Buffer.isBuffer(chunk) ? chunk.toString('utf-8') : String(chunk);
  return out;
}

function parse(wire: string): Array<{ type: string; content?: string; data?: unknown }> {
  return wire
    .replace(/\r\n/g, '\n')
    .split('\n\n')
    .filter((frame) => frame.includes('data:'))
    .map((frame) => JSON.parse(frame.split('\n').find((line) => line.startsWith('data:'))!.slice(5).trim()));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('isPreSummaryAgent — slug allow-list OR the pre-summary capability (D16)', () => {
  it('is true for the platform slug, with or without capabilities', () => {
    expect(isPreSummaryAgent('case-notes-pre-summary')).toBe(true);
    expect(isPreSummaryAgent('case-notes-pre-summary', [])).toBe(true);
  });

  it('is true for any slug carrying the pre-summary capability', () => {
    expect(isPreSummaryAgent('dermatology-pre-summary', ['pre-summary'])).toBe(true);
    expect(isPreSummaryAgent('dermatology-pre-summary', ['summarization', 'pre-summary'])).toBe(true);
  });

  it('is false for another slug without it', () => {
    expect(isPreSummaryAgent('dermatology-pre-summary')).toBe(false);
    expect(isPreSummaryAgent('casenote-finalization', ['finalization'])).toBe(false);
  });
});

describe('AgentResolverService — capabilities from the agent tags (D16)', () => {
  const agentRepository = { findPublishedActiveBySlug: vi.fn() };
  const aiModelRepository = { findById: vi.fn(), findBySlug: vi.fn() };
  const make = () =>
    new AgentResolverService(
      agentRepository as never,
      { findByAgentId: vi.fn(async () => []) } as never,
      aiModelRepository as never,
      { resolve: vi.fn() } as never,
      { resolveTenantCloudOverrides: vi.fn(async () => ({ overrides: {} })) } as never,
    );
  const row = (tags: unknown) => ({
    id: 'agent-1',
    tenantId: TENANT,
    slug: 'dermatology-pre-summary',
    versionNumber: 1,
    task: AgentTask.TEXT_GENERATION,
    tags,
    compiledConfig: {
      task: 'TEXT_GENERATION',
      service: 'llm',
      model: { id: 'm1', slug: 'gemma', provider: 'lm-studio', taskType: 'TEXT_GENERATION' },
      fallbacks: [],
      instruction: null,
      resolvedPrompt: null,
      parameters: {},
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      tools: [],
    },
  });

  beforeEach(() => {
    aiModelRepository.findById.mockResolvedValue({ id: 'm1', tenantId: SYSTEM_TENANT_ID, slug: 'gemma', provider: 'lm-studio', format: 'GGUF' });
  });

  it('carries the values of the `capability:` tags only', async () => {
    agentRepository.findPublishedActiveBySlug.mockResolvedValue(
      row(['tier:tenant-authored', 'task:llm', 'capability:pre-summary', 'phase:pre-summary', 'capability:summarization']),
    );
    const resolved = await make().resolve({ tenantId: TENANT, agentSlug: 'dermatology-pre-summary' });
    expect(resolved.capabilities).toEqual(['pre-summary', 'summarization']);
  });

  it('is an empty list for an untagged agent or an absent tag column', async () => {
    agentRepository.findPublishedActiveBySlug.mockResolvedValue(row([]));
    expect((await make().resolve({ tenantId: TENANT, agentSlug: 'x' })).capabilities).toEqual([]);
    agentRepository.findPublishedActiveBySlug.mockResolvedValue(row(undefined));
    expect((await make().resolve({ tenantId: TENANT, agentSlug: 'x' })).capabilities).toEqual([]);
  });
});

describe('AgentInvocationService.invokeText — department pre-summary agents (D16)', () => {
  it('blocking: a department-specific slug carrying the capability is guarded', async () => {
    post.mockResolvedValue({ data: { content: NKA } });
    const result = await service().invokeText(agent('dermatology-pre-summary', ['pre-summary']), TENANT, input, 'blocking');
    expect(result.text).not.toMatch(/no known allergies/i);
    expect(result.text).toContain('Allergy: penicillin (rash)');
  });

  it('blocking: the same slug WITHOUT the capability is untouched', async () => {
    post.mockResolvedValue({ data: { content: NKA } });
    const result = await service().invokeText(agent('dermatology-pre-summary'), TENANT, input, 'blocking');
    expect(result.text).toBe(NKA);
  });
});

describe('AgentInvocationService.invokeText — ?mode=stream is guarded too (D16)', () => {
  // TASK-1091 (Option A) replaced the hold-all release with a line-level one: one guarded chunk per line.
  it('releases the text line by line, guarded, then the terminal frame unchanged', async () => {
    post.mockResolvedValue({ data: Readable.from(sseFrames(['## Allergies\n- No known ', 'allergies documented\n\n## Active problems\n', '- Fever.'])) });
    const result = await service().invokeText(agent('dermatology-pre-summary', ['pre-summary']), TENANT, input, 'stream');
    const frames = parse(await drain(result.stream));
    const text = frames.filter((frame) => frame.type === 'chunk').map((frame) => frame.content).join('');
    expect(text).not.toMatch(/no known allergies/i);
    expect(text).toContain('Allergy: penicillin (rash)');
    expect(text).toContain('Fever.');
    expect(frames.map((frame) => frame.type)).toEqual(['meta', 'chunk', 'chunk', 'chunk', 'chunk', 'done']);
    expect(frames[5]).toMatchObject({ type: 'done', data: { usage: { prompt_tokens: 5, completion_tokens: 7 } } });
  });

  it('the platform slug streams guarded without any capability', async () => {
    post.mockResolvedValue({ data: Readable.from(sseFrames([NKA])) });
    const result = await service().invokeText(agent('case-notes-pre-summary'), TENANT, input, 'stream');
    const text = parse(await drain(result.stream)).filter((frame) => frame.type === 'chunk').map((frame) => frame.content).join('');
    expect(text).toContain('Allergy: penicillin (rash)');
  });

  it('a stream with no recorded allergy keeps its text', async () => {
    post.mockResolvedValue({ data: Readable.from(sseFrames(['## Active problems\n', '- Fever.'])) });
    const result = await service().invokeText(
      agent('dermatology-pre-summary', ['pre-summary']),
      TENANT,
      { text: 'Summarise.', variables: { current_department: 'Dermatology', formatted_previous_visits: '2025-11-14: Fever. No known allergies.' } },
      'stream',
    );
    const text = parse(await drain(result.stream)).filter((frame) => frame.type === 'chunk').map((frame) => frame.content).join('');
    expect(text).toBe('## Active problems\n- Fever.');
  });

  it('another agent streams byte-for-byte as TEXT wrote it', async () => {
    const wire = sseFrames([NKA]);
    post.mockResolvedValue({ data: Readable.from(wire) });
    const result = await service().invokeText(agent('general-medicine-summarization', ['summarization']), TENANT, input, 'stream');
    expect(await drain(result.stream)).toBe(Buffer.concat(wire).toString('utf-8'));
  });
});
