/**
 * TASK-1086 — the run-history client (paths verified against apps/api `AgentRunHistoryController`)
 * and the test panels' `runKind=test` marker on the business-plane invocation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAgentRun, invokeAgent, listAgentRuns, openAgentInvocationStream } from '../client';
import { agentKeys } from '../keys';

function installFetchMock(): URL[] {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      urls.push(new URL(String(input), 'http://test.local'));
      return new Response(JSON.stringify({ data: [], nextCursor: null, hasMore: false, limit: 20, output: {} }), {
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return urls;
}

afterEach(() => vi.unstubAllGlobals());

describe('run history client', () => {
  it('lists a lineage’s runs with only the filters that are set', async () => {
    const urls = installFetchMock();
    await listAgentRuns('clinic summarizer', { status: 'FAILED', limit: 20 });
    expect(urls[0].pathname).toBe('/api/hope/admin/agents/clinic%20summarizer/runs');
    expect(urls[0].searchParams.get('status')).toBe('FAILED');
    expect(urls[0].searchParams.get('limit')).toBe('20');
    expect(urls[0].searchParams.has('kind')).toBe(false);
    expect(urls[0].searchParams.has('cursor')).toBe(false);
  });

  it('reads one run masked, and sends reveal=true only when asked', async () => {
    const urls = installFetchMock();
    await getAgentRun('scribe', 'r1');
    await getAgentRun('scribe', 'r1', true);
    expect(urls[0].pathname).toBe('/api/hope/admin/agents/scribe/runs/r1');
    expect(urls[0].searchParams.has('reveal')).toBe(false);
    expect(urls[1].searchParams.get('reveal')).toBe('true');
  });

  it('keys the masked run apart from the list, per filter set', () => {
    expect(agentKeys.runs('scribe', { kind: 'test' })).not.toEqual(agentKeys.runs('scribe', {}));
    expect(agentKeys.run('scribe', 'r1')[0]).toBe(agentKeys.root[0]);
  });
});

describe('the published-agent test panel marks its calls as TEST runs', () => {
  it('blocking and stream invocations both carry runKind=test', async () => {
    const urls = installFetchMock();
    await invokeAgent('scribe', { message: 'x' });
    await openAgentInvocationStream('scribe', { message: 'x' }, new AbortController().signal).catch(() => undefined);
    expect(urls[0].searchParams.get('runKind')).toBe('test');
    expect(urls[0].searchParams.get('mode')).toBe('blocking');
    expect(urls[1].searchParams.get('runKind')).toBe('test');
    expect(urls[1].searchParams.get('mode')).toBe('stream');
  });
});
