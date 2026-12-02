/**
 * TASK-1114 OD-9 — `AsrAgentResolverService.resolveFromAgent`: the session for an agent the caller
 * ALREADY resolved (a draft under test). Same spec build as `resolve`; the primary is never
 * re-selected by slug or cascade, so a published version is never what a draft test transcribes on.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ResolvedAgent } from '@arcaai/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AsrAgentResolverService } from '../asr-agent-resolver.service';
import { permissiveAvailabilityFor } from '../../../ai-model/__tests__/permissive-model-gate';

const FIXTURE_PATH = resolve(__dirname, '../../../../../../../tests/contracts/resolved-asr-spec.fixture.json');
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')) as Record<string, { input: { agent: ResolvedAgent } }>;
const platformAgent = fixture.platformDefault.input.agent;

const TENANT = '50000000-0000-0000-0000-000000000000';
const agents = { resolve: vi.fn() };
const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  credentials.resolve.mockResolvedValue(null);
});

describe('AsrAgentResolverService.resolveFromAgent (TASK-1114)', () => {
  it('builds the session from the given agent and never resolves a primary itself', async () => {
    const draft = { ...platformAgent, agentId: 'draft-1', agentVersionId: 'draft-1', source: 'explicit' as const };
    const { spec } = await new AsrAgentResolverService(agents as never, credentials as never).resolveFromAgent(draft, TENANT);

    expect(spec.runtimeKey).toBe('draft-1');
    expect(spec.agent).toMatchObject({ versionId: 'draft-1', source: 'explicit' });
    expect(agents.resolve).not.toHaveBeenCalled();
  });
});
