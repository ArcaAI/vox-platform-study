/**
 * TASK-1114 AC-13 / AC-16 / AC-17 (+ AC-12) — the NAMED_ENTITY_RECOGNITION test panel.
 * - draft: `POST admin/agents/:id/test {input:{text}}` → `{kind:'ner', entities, vitals, metrics}` → local trace
 * - live: the studio's `startLiveRun({text})` (the studio streams that trace; the panel shows output)
 * - the confidence threshold re-filters the result on the client, with no new call, and is never saved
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
  invokeAgent: vi.fn(),
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  runDraftTaskTest: vi.fn(),
}));

const runDraft = vi.mocked(panelApi.runDraftTaskTest);
const updateAgent = vi.mocked(agentClient.updateAgent);
const invokeAgent = vi.mocked(agentClient.invokeAgent);

const TEXT = 'Started atorvastatin 20 mg. No chest pain.';
const ENTITIES: panelApi.TaskNerEntity[] = [
  {
    text: 'atorvastatin',
    label: 'MEDICATION',
    start: 8,
    end: 20,
    score: 0.94,
    assertion: 'PRESENT',
    normalizedText: 'Atorvastatin',
    codes: { rxnorm: '83367' },
  },
  { text: '20 mg', label: 'DOSAGE', start: 21, end: 26, score: 0.88 },
  { text: 'chest pain', label: 'PROBLEM', start: 31, end: 41, score: 0.41, assertion: 'ABSENT', codes: { snomed: '29857009' } },
];

beforeEach(() => {
  runDraft.mockResolvedValue({
    kind: 'ner',
    entities: ENTITIES,
    vitals: [{ name: 'Heart rate', value: 72, unit: 'bpm' }],
    metrics: { inferenceMs: 84, device: 'cpu', charCount: TEXT.length, modelVersion: '1.2.0' },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.documentElement.classList.remove('dark');
});

const ner = agentRow({ task: 'NAMED_ENTITY_RECOGNITION', slug: 'medical-ner', parameters: { threshold: 0.5 } });

function typeText(value: string) {
  fireEvent.change(screen.getByLabelText('Test text'), { target: { value } });
}

function entityRows() {
  const table = screen.getByRole('table', { name: /Entities/ });
  return within(table).getAllByRole('row').slice(1);
}

describe('NER task panel', () => {
  it('registers a run only once there is text', () => {
    const view = renderPanel(ner);
    expect(view.currentRun()).toBeNull();
    typeText(TEXT);
    expect(view.currentRun()).toBeTypeOf('function');
  });

  it('TASK-1123 OD-3 — an entity with no assertion reads "Not checked", not a default', async () => {
    runDraft.mockResolvedValueOnce({
      kind: 'ner',
      entities: [{ text: 'wounds', label: 'SIGN_SYMPTOM', start: 3, end: 9, score: 0.9 }],
      vitals: null,
      assertionComputed: false,
      metrics: {},
    });
    const view = renderPanel(ner);
    typeText(TEXT);
    await view.run();
    await screen.findByRole('table', { name: /Entities/ });
    expect(within(entityRows()[0]!).getByText('Not checked')).toBeTruthy();
  });

  it('runs the draft and shows entities, assertion, codes, normalized text, vitals and metrics', async () => {
    const view = renderPanel(ner);
    typeText(TEXT);
    await view.run();
    await waitFor(() => expect(runDraft).toHaveBeenCalledWith('agent-1', { input: { text: TEXT } }, expect.any(AbortSignal)));
    await screen.findByRole('table', { name: /Entities/ });

    const rows = entityRows();
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('atorvastatin')).toBeTruthy();
    expect(within(rows[0]!).getByText('Present')).toBeTruthy();
    expect(within(rows[0]!).getByText('RxNorm 83367')).toBeTruthy();
    expect(within(rows[0]!).getByText('Atorvastatin')).toBeTruthy();
    expect(screen.getByText(/2 shown · 1 below threshold/)).toBeTruthy();
    expect(screen.getByText('Heart rate')).toBeTruthy();
    expect(screen.getByText('72 bpm')).toBeTruthy();
    expect(screen.getByText('84 ms')).toBeTruthy();
    // highlights carry the label as text, not colour alone
    const highlights = screen.getByRole('region', { name: 'Highlighted text' });
    expect(within(highlights).getByText('MEDICATION')).toBeTruthy();
    await waitFor(() => expect(view.props.onTrace).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' })));
    expect(updateAgent).not.toHaveBeenCalled();
  });

  it('re-filters the result on the client when the threshold moves — no new call, nothing saved', async () => {
    const view = renderPanel(ner);
    typeText(TEXT);
    await view.run();
    await screen.findByRole('table', { name: /Entities/ });
    expect(entityRows()).toHaveLength(2);

    const threshold = screen.getByLabelText(/Confidence threshold/);
    expect(screen.getAllByText('This test only').length).toBeGreaterThan(0);
    fireEvent.change(threshold, { target: { value: '0.3' } });
    expect(entityRows()).toHaveLength(3);
    expect(screen.getByText(/3 shown · 0 below threshold/)).toBeTruthy();
    fireEvent.change(threshold, { target: { value: '0.9' } });
    expect(entityRows()).toHaveLength(1);

    expect(runDraft).toHaveBeenCalledTimes(1);
    expect(invokeAgent).not.toHaveBeenCalled();
    expect(updateAgent).not.toHaveBeenCalled();
  });

  it('runs the live version through startLiveRun and renders its output without building a trace', async () => {
    const live = vi.fn(async () => ({ runId: 'run-9', status: 'COMPLETED' as const, output: { entities: ENTITIES } }));
    const view = renderPanel(
      agentRow({ task: 'NAMED_ENTITY_RECOGNITION', slug: 'medical-ner', status: 'PUBLISHED', isActive: true }),
      'active',
      live,
    );
    typeText(TEXT);
    await view.run();
    await waitFor(() => expect(view.props.startLiveRun).toHaveBeenCalledWith({ text: TEXT }, expect.any(AbortSignal)));
    expect(runDraft).not.toHaveBeenCalled();
    await screen.findByRole('table', { name: /Entities/ });
    expect(view.props.onTrace).not.toHaveBeenCalledWith(expect.objectContaining({ runId: expect.anything() }));
  });

  it('registers Stop while running and aborts the live run', async () => {
    let signal: AbortSignal | undefined;
    const live = vi.fn((_body: Record<string, unknown>, s: AbortSignal) => {
      signal = s;
      return new Promise<never>(() => undefined);
    });
    const view = renderPanel(agentRow({ task: 'NAMED_ENTITY_RECOGNITION', status: 'PUBLISHED', isActive: true }), 'active', live);
    typeText(TEXT);
    await view.run();
    await waitFor(() => expect(view.currentStop()).toBeTypeOf('function'));
    view.currentStop()!();
    expect(signal?.aborted).toBe(true);
  });

  it('has no axe violations in either theme', async () => {
    const view = renderPanel(ner);
    typeText(TEXT);
    await view.run();
    await screen.findByRole('table', { name: /Entities/ });
    expect(await axe(view.container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(view.container)).toHaveNoViolations();
  });
});
