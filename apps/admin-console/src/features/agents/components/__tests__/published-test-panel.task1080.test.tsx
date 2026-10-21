/**
 * TASK-1080 C1 #1 #2 #3 #4 #5 #8 #9 #27 #29 — testing a PUBLISHED agent of ANY task from the console.
 * `fetch` is stubbed at the network boundary (the BFF proxy path), as every feature test does.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { Agent } from '../../api/types';
import { PublishedTestPanel } from '../published-test-panel';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a-1',
    tenantId: 'tnt-1',
    slug: 'clinic-summarizer',
    name: 'Clinic summarizer',
    description: null,
    task: 'TEXT_GENERATION',
    versionNumber: 3,
    parentVersionId: null,
    sourceAgentId: null,
    sourceTenantId: null,
    sourceSlug: null,
    sourceVersionNumber: null,
    status: 'PUBLISHED',
    isActive: true,
    modelId: 'm-1',
    contextSchemaId: null,
    contextSchemaVersionNumber: null,
    modelSlug: 'lms-gemma',
    fallbacks: [],
    instruction: { systemPrompt: 'Summarise in a {{tone}} tone.' },
    parameters: {},
    inputSchema: null,
    outputSchema: null,
    tools: null,
    compiledConfig: { requiredVariables: ['tone'] },
    compiledConfigChecksum: null,
    validationReport: null,
    validatedAt: null,
    publishedAt: '2026-09-02T10:00:00.000Z',
    deprecatedAt: null,
    resourceStatus: 'ENABLED',
    tags: [],
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-02T10:00:00.000Z',
    createdBy: null,
    updatedBy: null,
    version: 1,
    ...overrides,
  };
}

interface Call {
  path: string;
  search: string;
  method: string;
  body: unknown;
}

function stub(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local');
      const raw = init?.body;
      const call = { path: url.pathname, search: url.search, method: init?.method ?? 'GET', body: typeof raw === 'string' ? JSON.parse(raw) : raw };
      calls.push(call);
      return handler(call);
    }),
  );
  return calls;
}

const OK_TEXT = {
  agentSlug: 'clinic-summarizer',
  agentVersionId: 'ver-3-id',
  output: { text: 'A short summary.' },
  provider: 'lm-studio',
  model: 'gemma-4',
  usage: { promptTokens: 120, completionTokens: 30 },
  promptFragments: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  cleanup();
});

describe('PublishedTestPanel — text generation', () => {
  it('sends `message` + the prompt values the agent requires (never the deprecated `text`), then shows the run summary', async () => {
    const calls = stub(() => Response.json(OK_TEXT));
    renderWithProviders(<PublishedTestPanel agent={agent()} />);

    fireEvent.click(screen.getByRole('switch', { name: /stream the answer/i }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Patient has a cough.' } });
    fireEvent.change(screen.getByLabelText('tone'), { target: { value: 'warm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    expect(await screen.findByText('A short summary.')).toBeTruthy();
    const invocation = calls.find((call) => call.path === '/api/hope/agents/clinic-summarizer/invocations');
    expect(invocation?.search).toContain('mode=blocking');
    expect(invocation?.body).toEqual({ message: 'Patient has a cough.', variables: { tone: 'warm' } });
    expect(screen.getByText(/120 in · 30 out/)).toBeTruthy();
    expect(screen.getByText(/lm-studio \/ gemma-4/)).toBeTruthy();
    expect(screen.getByText('ver-3-id')).toBeTruthy();
    expect(screen.getByText(/billed/i)).toBeTruthy();
  });

  it('lists the inputSchema problems inline and keeps them with a Retry (not a toast)', async () => {
    stub(() => Response.json({ statusCode: 400, message: 'The invocation body does not match the agent’s inputSchema.', problems: ['/message: must be string'] }, { status: 400 }));
    renderWithProviders(<PublishedTestPanel agent={agent()} />);

    fireEvent.click(screen.getByRole('switch', { name: /stream the answer/i }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    expect(await screen.findByText('/message: must be string')).toBeTruthy();
    expect(screen.getByRole('button', { name: /retry/i })).toBeTruthy();
  });

  it('shows a guardrail block as a persistent panel', async () => {
    stub(() => Response.json({ statusCode: 422, type: 'urn:hope:problem:guardrail-blocked', code: 'CONTENT_BLOCKED_INBOUND', message: 'blocked' }, { status: 422 }));
    renderWithProviders(<PublishedTestPanel agent={agent()} />);

    fireEvent.click(screen.getByRole('switch', { name: /stream the answer/i }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => expect(document.querySelector('[data-slot="guardrail-block-panel"]')).toBeTruthy());
  });

  it('streams the answer token by token and reports the finish reason', async () => {
    const encoder = new TextEncoder();
    const frames = ['event: meta\ndata: {"generation_id":"g1"}\n\n', 'event: chunk\ndata: {"content":"Hello "}\n\n', 'event: chunk\ndata: {"content":"world"}\n\n', 'event: done\ndata: {"finish_reason":"stop"}\n\n'];
    const calls = stub(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const frame of frames) controller.enqueue(encoder.encode(frame));
              controller.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    renderWithProviders(<PublishedTestPanel agent={agent({ compiledConfig: null })} />);

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    expect(await screen.findByText('Hello world')).toBeTruthy();
    expect(calls[0]?.search).toContain('mode=stream');
    expect(await screen.findByText(/stop/)).toBeTruthy();
  });

  it('prefers the server-measured metrics on a blocking answer and labels the cost an estimate (TASK-1083)', async () => {
    stub(() =>
      Response.json({
        ...OK_TEXT,
        metrics: { latencyMs: 3200, ttftMs: null, inputTokens: 1000, outputTokens: 200, costEstimate: { amount: 0.0042, currency: 'USD' }, provider: 'lm-studio', model: 'gemma-4' },
      }),
    );
    renderWithProviders(<PublishedTestPanel agent={agent({ compiledConfig: null })} />);

    fireEvent.click(screen.getByRole('switch', { name: /stream the answer/i }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    const summary = await screen.findByLabelText('Run summary');
    expect(summary.textContent).toMatch(/3\.2 s/);
    expect(summary.textContent).toMatch(/1,?000 in · 200 out/);
    expect(summary.textContent).toMatch(/≈ \$0\.0042/);
    expect(summary.textContent).toMatch(/estimate/i);
  });

  it('adds the server cost estimate from the trailing `metrics` frame of a stream (TASK-1083)', async () => {
    const encoder = new TextEncoder();
    const metrics = { latencyMs: 2500, ttftMs: 300, inputTokens: 120, outputTokens: 40, costEstimate: { amount: 0.001, currency: 'USD' }, provider: 'lm-studio', model: 'gemma-4' };
    const frames = [
      'event: chunk\ndata: {"content":"Hello world"}\n\n',
      'event: done\ndata: {"finish_reason":"stop"}\n\n',
      `event: metrics\ndata: ${JSON.stringify(metrics)}\n\n`,
    ];
    stub(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const frame of frames) controller.enqueue(encoder.encode(frame));
              controller.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    renderWithProviders(<PublishedTestPanel agent={agent({ compiledConfig: null })} />);

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    const summary = await screen.findByLabelText('Run summary');
    expect(summary.textContent).toMatch(/2\.5 s/);
    expect(summary.textContent).toMatch(/first text after 0\.3 s/);
    expect(summary.textContent).toMatch(/≈ \$0\.001/);
  });

  it('survives a malformed `metrics` frame by keeping the browser-measured summary (TASK-1083)', async () => {
    const encoder = new TextEncoder();
    const frames = ['event: chunk\ndata: {"content":"Hello"}\n\n', 'event: done\ndata: {"finish_reason":"stop"}\n\n', 'event: metrics\ndata: not json\n\n'];
    stub(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const frame of frames) controller.enqueue(encoder.encode(frame));
              controller.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    renderWithProviders(<PublishedTestPanel agent={agent({ compiledConfig: null })} />);

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    const summary = await screen.findByLabelText('Run summary');
    expect(summary.textContent).not.toMatch(/Cost/);
  });

  it('explains why Run is disabled when there is nothing to send', () => {
    stub(() => Response.json(OK_TEXT));
    renderWithProviders(<PublishedTestPanel agent={agent({ compiledConfig: null })} />);
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/enter a message/i)).toBeTruthy();
  });
});

describe('PublishedTestPanel — the other tasks', () => {
  it('NER posts `text` and lists the entities', async () => {
    const calls = stub(() =>
      Response.json({ agentSlug: 'ner', agentVersionId: 'v', output: { entities: [{ text: 'aspirin', label: 'medication', start: 0, end: 7, score: 0.98 }] }, provider: 'hope', model: 'gliner', usage: null }),
    );
    renderWithProviders(<PublishedTestPanel agent={agent({ slug: 'ner', task: 'NAMED_ENTITY_RECOGNITION', compiledConfig: null })} />);

    expect(screen.queryByRole('switch', { name: /stream the answer/i })).toBeNull();
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'aspirin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    expect(await screen.findByRole('cell', { name: 'medication' })).toBeTruthy();
    expect(calls[0]?.body).toEqual({ text: 'aspirin' });
  });

  it('TTS synthesises and offers a player', async () => {
    const calls = stub(() => new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }), { headers: { 'content-type': 'audio/wav' } }));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
    renderWithProviders(<PublishedTestPanel agent={agent({ slug: 'voice', task: 'TEXT_TO_SPEECH', compiledConfig: null })} />);

    fireEvent.change(screen.getByLabelText('Text to speak'), { target: { value: 'Hello there' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => expect(document.querySelector('audio')).toBeTruthy());
    expect(calls[0]?.path).toBe('/api/hope/agents/voice/speech');
    expect(calls[0]?.body).toEqual({ text: 'Hello there' });
  });

  it('STT uploads the file, starts a job on THIS agent and shows the transcript', async () => {
    const calls = stub((call) => {
      if (call.path === '/api/hope/media') return Response.json({ mediaId: 'med-1', mime: 'audio/wav', sizeBytes: 3 }, { status: 201 });
      if (call.path === '/api/hope/agents/asr/transcriptions') return Response.json({ id: 'job-1', status: 'QUEUED', agentSlug: 'asr', agentVersionId: 'v', sseUrl: '/x' }, { status: 201 });
      if (call.path === '/api/hope/audio/transcription-jobs/job-1')
        return Response.json({ id: 'job-1', status: 'COMPLETED', progress: 100, queuedAt: '2026-10-21T10:00:00.000Z', completedAt: '2026-10-21T10:00:04.000Z', resultText: 'The patient reports a cough.' });
      throw new Error(`unhandled ${call.path}`);
    });
    renderWithProviders(<PublishedTestPanel agent={agent({ slug: 'asr', task: 'SPEECH_TO_TEXT', compiledConfig: null })} />);

    const file = new File([new Uint8Array([1, 2, 3])], 'visit.wav', { type: 'audio/wav' });
    fireEvent.change(screen.getByLabelText('Audio file'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    expect(await screen.findByText('The patient reports a cough.')).toBeTruthy();
    expect(calls.find((call) => call.path === '/api/hope/agents/asr/transcriptions')?.body).toEqual({ mediaId: 'med-1' });
  });
});

describe('PublishedTestPanel — accessibility', () => {
  for (const task of ['TEXT_GENERATION', 'NAMED_ENTITY_RECOGNITION', 'TEXT_TO_SPEECH', 'SPEECH_TO_TEXT'] as const) {
    it(`has no axe violations for ${task}`, async () => {
      stub(() => Response.json({}));
      const { container } = renderWithProviders(<PublishedTestPanel agent={agent({ task })} />);
      expect(await axe(container)).toHaveNoViolations();
    });
  }
});
