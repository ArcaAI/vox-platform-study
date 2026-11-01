/**
 * TASK-1114 AC-3 — the Model tab shows every field of a model call: provider, model, connection
 * (name, or "Platform default"), funding, attempt n/N with the fallback chain and each failed
 * candidate's error code, parameters, finish reason, TTFT, latency, tokens, cost (est.) and a
 * copyable request id. Media calls show their own fields (OD-11).
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { foldRunTrace, fromTtsBlob, llmCallsOf } from '../lib/run-trace';
import type { TraceEnvelope } from '../lib/types';
import { agentRunEvents } from '../lib/__tests__/fixtures';
import { SpanModel } from '../span-detail/span-model';

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('dark');
});

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

function valueOf(label: string): string {
  const term = screen.getAllByRole('term').find((dt) => dt.textContent === label);
  if (!term) throw new Error(`no term ${label}`);
  return term.nextElementSibling?.textContent ?? '';
}

const trace = foldRunTrace(agentRunEvents());
const serving = llmCallsOf(trace, 'node:agent/a1')[1]!;

describe('SpanModel', () => {
  it('shows every AC-3 field for the serving call', () => {
    render(<SpanModel trace={trace} span={serving} />);
    expect(valueOf('Provider')).toBe('lm-studio');
    expect(valueOf('Model')).toBe('model-b');
    expect(valueOf('Connection')).toBe('Platform default');
    expect(valueOf('Funding')).toBe('Platform');
    expect(valueOf('Attempt')).toBe('2 of 2 · fallback from model-a');
    expect(valueOf('Parameters')).toBe('temperature 0.2 · maxTokens 2048 · stream on');
    expect(valueOf('Finish reason')).toBe('stop');
    expect(valueOf('First token')).toBe('410 ms');
    expect(valueOf('Total latency')).toBe('2.9 s');
    expect(valueOf('Tokens in → out')).toBe('1,204 → 380');
    expect(valueOf('Cost')).toBe('$0.004 est.');
    expect(valueOf('Request id')).toContain('req_2');
  });

  it('says "Platform default" only on a platform-funded call; otherwise "Not reported" (review U-2)', () => {
    const unreported = { ...serving, model: { ...serving.model!, response: { ...serving.model!.response!, fundingTier: undefined, connectionId: undefined } } };
    render(<SpanModel trace={trace} span={unreported} />);
    expect(valueOf('Connection')).toBe('Not reported');
    cleanup();
    const byok = { ...serving, model: { ...serving.model!, response: { ...serving.model!.response!, fundingTier: 'byok' as const, connectionId: undefined } } };
    render(<SpanModel trace={trace} span={byok} />);
    expect(valueOf('Connection')).toBe('Not reported');
  });

  it('lists the fallback chain with each failed candidate\'s error code', () => {
    render(<SpanModel trace={trace} span={serving} />);
    const chain = within(screen.getByRole('list', { name: 'Fallback chain' })).getAllByRole('listitem');
    expect(chain).toHaveLength(2);
    expect(chain[0]!.textContent).toContain('Failed');
    expect(chain[0]!.textContent).toContain('model-a');
    expect(chain[0]!.textContent).toContain('TEXT_PROVIDER_TIMEOUT');
    expect(chain[1]!.textContent).toContain('Served');
    expect(chain[1]!.textContent).toContain('model-b');
  });

  it('names the connection when known, else shows its id', () => {
    const events = agentRunEvents().map((e): TraceEnvelope => (e.seq === 9 ? { ...e, data: { ...(e.data as object), connectionId: 'conn_1', fundingTier: 'byok' } } : e));
    const withConn = foldRunTrace(events);
    const call = llmCallsOf(withConn, 'node:agent/a1')[1]!;
    const { rerender } = render(<SpanModel trace={withConn} span={call} connectionNames={{ conn_1: 'Hope default' }} />);
    expect(valueOf('Connection')).toBe('Hope default');
    expect(valueOf('Funding')).toBe('Your key (BYOK)');
    rerender(<SpanModel trace={withConn} span={call} />);
    expect(valueOf('Connection')).toBe('conn_1');
  });

  it('copies the request id', async () => {
    render(<SpanModel trace={trace} span={serving} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy request id' }));
    });
    expect(writeText).toHaveBeenCalledWith('req_2');
  });

  it('shows the media fields of a synthesis call', () => {
    const tts = fromTtsBlob(
      { format: 'wav', sampleRate: 24000, metrics: { ttfaMs: 180, synthesisMs: 950, audioSeconds: 3.1, characters: 120, device: 'cuda', provider: 'kokoro', model: 'kokoro-v1' } },
      { runId: 'tts_1', startedAt: 0 },
    );
    const call = Object.values(tts.spans).find((s) => s.kind === 'tts')!;
    render(<SpanModel trace={tts} span={call} />);
    expect(valueOf('First audio')).toBe('180 ms');
    expect(valueOf('Audio')).toBe('3.1 s');
    expect(valueOf('Characters')).toBe('120');
    expect(valueOf('Sample rate')).toBe('24,000 Hz');
    expect(valueOf('Format')).toBe('wav');
    expect(valueOf('Device')).toBe('cuda');
  });

  it('has no axe violations in either theme', async () => {
    const { container } = render(<SpanModel trace={trace} span={serving} />);
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
