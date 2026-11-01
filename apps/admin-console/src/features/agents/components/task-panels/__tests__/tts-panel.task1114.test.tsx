/**
 * TASK-1114 AC-13 / AC-15 / AC-17 (+ AC-12) — the TEXT_TO_SPEECH test panel.
 * - draft: `POST admin/agents/:id/test {input:{text|ssml}, overrides:{voice,speed}}` → `{kind:'tts', …}`
 * - live: `POST agents/:slug/speech {delivery:'blob'}` (the published route takes no overrides)
 * - every take is kept, with its player and metrics, so takes can be compared
 * The network is mocked at the client-function level.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import * as agentClient from '../../../api/client';
import * as panelApi from '../api';
import { agentRow, renderPanel } from './panel-harness';

vi.mock('../../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/client')>()),
  updateAgent: vi.fn(),
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  runDraftTaskTest: vi.fn(),
  synthesizeSpeechBlob: vi.fn(),
}));

const runDraft = vi.mocked(panelApi.runDraftTaskTest);
const synthesize = vi.mocked(panelApi.synthesizeSpeechBlob);
const updateAgent = vi.mocked(agentClient.updateAgent);

const METRICS = {
  ttfaMs: 280,
  synthesisMs: 1900,
  audioSeconds: 24.1,
  characters: 418,
  sampleRate: 24000,
  format: 'mp3',
  device: 'cuda:0',
  provider: 'kokoro',
  model: 'kokoro-local',
};

function blob(n: number) {
  return {
    mediaId: `media-${n}`,
    url: `https://silo.test/take-${n}.mp3`,
    expiresAt: '2026-11-01T00:00:00.000Z',
    format: 'mp3',
    sampleRate: 24000,
    durationMs: 24100,
    metrics: METRICS,
  };
}

let take = 0;
beforeEach(() => {
  take = 0;
  runDraft.mockImplementation(async () => ({ kind: 'tts', ...blob(++take) }));
  synthesize.mockImplementation(async () => blob(++take));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.documentElement.classList.remove('dark');
});

const tts = agentRow({ task: 'TEXT_TO_SPEECH', parameters: { voice: 'af_heart', speed: 1 } });

function typeText(value: string) {
  fireEvent.change(screen.getByLabelText('Test text'), { target: { value } });
}

describe('TTS task panel', () => {
  it('registers a run only once there is text', () => {
    const view = renderPanel(tts);
    expect(view.currentRun()).toBeNull();
    typeText('Take one tablet.');
    expect(view.currentRun()).toBeTypeOf('function');
  });

  it('labels the overrides "This test only", sends them per request and never saves them', async () => {
    const view = renderPanel(tts);
    const overrides = screen.getByRole('group', { name: /This test only/ });
    expect(within(overrides).getByText(/not saved to the agent/)).toBeTruthy();
    typeText('Take one tablet.');
    fireEvent.change(within(overrides).getByLabelText('Voice'), { target: { value: 'af_bella' } });
    fireEvent.change(within(overrides).getByLabelText('Speed'), { target: { value: '1.2' } });
    await view.run();

    await waitFor(() =>
      expect(runDraft).toHaveBeenCalledWith(
        'agent-1',
        { input: { text: 'Take one tablet.' }, overrides: { voice: 'af_bella', speed: 1.2 } },
        expect.any(AbortSignal),
      ),
    );
    expect(updateAgent).not.toHaveBeenCalled();
    await waitFor(() => expect(view.props.onTrace).toHaveBeenCalledWith(expect.objectContaining({ runId: 'media-1', kind: 'tts' })));
  });

  it('keeps every take, newest first, with its own player and metrics', async () => {
    const view = renderPanel(tts);
    typeText('Take one tablet.');
    await view.run();
    await screen.findByRole('heading', { name: /Take 1/ });
    expect(screen.getByText('First audio')).toBeTruthy();
    expect(screen.getByText('280 ms')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'SSML' }));
    typeText('<speak>Take <break time="400ms"/> one.</speak>');
    await view.run();
    await waitFor(() =>
      expect(runDraft).toHaveBeenLastCalledWith(
        'agent-1',
        { input: { ssml: '<speak>Take <break time="400ms"/> one.</speak>' } },
        expect.any(AbortSignal),
      ),
    );

    const takes = await screen.findByRole('list', { name: 'Takes' });
    const items = within(takes).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole('heading', { name: /Take 2/ })).toBeTruthy();
    expect(within(items[1]!).getByRole('heading', { name: /Take 1/ })).toBeTruthy();
    expect(items[0]!.querySelector('audio')?.getAttribute('src')).toBe('https://silo.test/take-2.mp3');
    expect(items[1]!.querySelector('audio')?.getAttribute('src')).toBe('https://silo.test/take-1.mp3');
    expect(within(items[1]!).getByText(/af_bella|Agent voice/)).toBeTruthy();

    // re-open an earlier take in the inspector
    view.props.onTrace.mockClear();
    fireEvent.click(within(items[1]!).getByRole('button', { name: 'Inspect take 1' }));
    expect(view.props.onTrace).toHaveBeenCalledWith(expect.objectContaining({ runId: 'media-1' }));
  });

  it('refuses malformed SSML before any call', () => {
    const view = renderPanel(tts);
    fireEvent.click(screen.getByRole('radio', { name: 'SSML' }));
    typeText('<speak>unclosed');
    expect(screen.getByText(/SSML is not well-formed/)).toBeTruthy();
    expect(view.currentRun()).toBeNull();
  });

  it('runs the live version in blob mode and offers no overrides there', async () => {
    const view = renderPanel(agentRow({ task: 'TEXT_TO_SPEECH', status: 'PUBLISHED', isActive: true }), 'active');
    expect(screen.getByLabelText('Voice')).toHaveProperty('disabled', true);
    expect(screen.getByText(/published route uses the agent's own voice and speed/)).toBeTruthy();
    typeText('Hello');
    await view.run();
    await waitFor(() => expect(synthesize).toHaveBeenCalledWith('consult-agent', { text: 'Hello' }, expect.any(AbortSignal)));
    expect(runDraft).not.toHaveBeenCalled();
    await screen.findByRole('heading', { name: /Take 1/ });
  });

  it('registers Stop while synthesising and aborts the request', async () => {
    let signal: AbortSignal | undefined;
    runDraft.mockImplementation((_id, _body, s) => {
      signal = s;
      return new Promise(() => undefined);
    });
    const view = renderPanel(tts);
    typeText('Hello');
    await view.run();
    await waitFor(() => expect(view.currentStop()).toBeTypeOf('function'));
    view.currentStop()!();
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(view.props.onRunningChange).toHaveBeenLastCalledWith(false));
  });

  it('has no axe violations in either theme', async () => {
    const view = renderPanel(tts);
    typeText('Take one tablet.');
    await view.run();
    await screen.findByRole('heading', { name: /Take 1/ });
    expect(await axe(view.container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(view.container)).toHaveNoViolations();
  });
});
