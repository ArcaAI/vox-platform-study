/**
 * TASK-1091 — streaming a PRE-SUMMARY agent from the console. The gateway now releases the guarded text
 * line by line, so the panel: reserves the output space up front (no layout jump as lines arrive), marks
 * it `aria-busy` while text is streaming, announces "Pre-summary ready" once when the `done` frame lands
 * (never per line), and — when the request's own records stated an allergy — says the allergies were
 * checked against them (client-derived; the wire carries no such field).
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
    slug: 'case-notes-pre-summary',
    name: 'Case notes pre-summary',
    description: null,
    task: 'TEXT_GENERATION',
    versionNumber: 2,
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
    instruction: { systemPrompt: 'Summarise {{formatted_previous_visits}}' },
    parameters: {},
    inputSchema: null,
    outputSchema: null,
    tools: null,
    compiledConfig: { requiredVariables: ['formatted_previous_visits'] },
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

/** A stream the test drives frame by frame. */
function controlledStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } })),
  );
  return {
    send: (frame: string) => controller.enqueue(encoder.encode(frame)),
    close: () => controller.close(),
  };
}

const chunk = (content: string) => `event: chunk\ndata: ${JSON.stringify({ type: 'chunk', content })}\n\n`;
const DONE = 'event: done\ndata: {"type":"done","data":{"finish_reason":"stop"}}\n\n';
const RECORD_WITH_ALLERGY = '2025-11-14: Fever. Allergy: penicillin (rash).';

function run(records: string) {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Summarise.' } });
  fireEvent.change(screen.getByLabelText('formatted_previous_visits'), { target: { value: records } });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  cleanup();
});

describe('PublishedTestPanel — streaming a pre-summary agent (TASK-1091)', () => {
  it('reserves the output space and is aria-busy while lines stream; announces "Pre-summary ready" once at done', async () => {
    const wire = controlledStream();
    const { container } = renderWithProviders(<PublishedTestPanel agent={agent()} />);
    run(RECORD_WITH_ALLERGY);

    const region = await screen.findByRole('region', { name: 'Output' });
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(region.className).toMatch(/min-h-/);

    wire.send(chunk('## Allergies'));
    expect(await screen.findByText('## Allergies')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Output' }).getAttribute('aria-busy')).toBe('true');
    const status = screen.getByRole('status');
    expect(status.textContent).not.toMatch(/ready/i);
    expect(screen.queryByText(/allergies checked against prior records/i)).toBeNull();

    wire.send(chunk('\n- Allergy: penicillin (rash)'));
    wire.send(DONE);
    wire.close();

    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Pre-summary ready.'));
    expect(screen.getByRole('region', { name: 'Output' }).getAttribute('aria-busy')).toBe('false');
    expect(screen.getByText(/allergies checked against prior records/i)).toBeTruthy();
    // The run summary still carries the timing; the announcement is not replaced by it.
    expect(await screen.findByLabelText('Run summary')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Pre-summary ready.');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('no allergy in the request`s records: no marker', async () => {
    const wire = controlledStream();
    renderWithProviders(<PublishedTestPanel agent={agent()} />);
    run('2025-11-14: Fever. No known allergies.');
    wire.send(chunk('## Active problems\n- Fever.'));
    wire.send(DONE);
    wire.close();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Pre-summary ready.'));
    expect(screen.queryByText(/allergies checked against prior records/i)).toBeNull();
  });

  it('a department agent tagged with the pre-summary capability gets the same treatment', async () => {
    const wire = controlledStream();
    renderWithProviders(<PublishedTestPanel agent={agent({ slug: 'dermatology-pre-summary', tags: ['capability:pre-summary'] })} />);
    run(RECORD_WITH_ALLERGY);
    wire.send(chunk('Allergy: penicillin (rash)'));
    wire.send(DONE);
    wire.close();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Pre-summary ready.'));
    expect(screen.getByText(/allergies checked against prior records/i)).toBeTruthy();
  });

  it('any other agent keeps the plain "Finished in" announcement and shows no marker', async () => {
    const wire = controlledStream();
    renderWithProviders(<PublishedTestPanel agent={agent({ slug: 'clinic-summarizer' })} />);
    run(RECORD_WITH_ALLERGY);
    wire.send(chunk('A summary.'));
    wire.send(DONE);
    wire.close();
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Finished in/));
    expect(screen.queryByText(/allergies checked against prior records/i)).toBeNull();
  });
});
