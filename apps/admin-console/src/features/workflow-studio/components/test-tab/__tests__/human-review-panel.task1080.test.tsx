/**
 * TASK-1080 F-01 — a sandbox run parked on a `core.humanReview` node could not be released from the
 * Test tab (it waited until its timeout), and a run paused on a guardrail hold had no resume. The
 * Test tab now shows "Waiting for review" with Approve / Reject (comment, edited payload when the
 * node allows editing) and a resume action on the Guardrail panel when the run has a consultation.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { foldRunEvents } from '@/shared/sandbox/api/run-fold';
import type { RunEvent } from '@/shared/sandbox/api/run-protocol';
import { HumanReviewPanel, waitingReviews } from '../human-review-panel';
import { TestGuardrailPanel } from '../test-guardrail-panel';

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

interface Call {
  path: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}
let calls: Call[] = [];
let respond: (call: Call) => Response | undefined = () => undefined;

beforeEach(() => {
  calls = [];
  respond = () => undefined;
  toast.success.mockClear();
  toast.error.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = {
        path: new URL(String(input), 'http://test.local').pathname,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      };
      calls.push(call);
      return respond(call) ?? Response.json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

const REVIEW_PATH = '/api/hope/workflows/scribe/runs/run-1/reviews/rev';
const waiting = { runId: 'run-1', nodeId: 'rev', exists: true, phase: 'waiting', escalations: 0, decided: false, decision: null };

function ev(seq: number, type: string, data: Record<string, unknown>, nodeId?: string): RunEvent {
  return { seq, runId: 'run-1', type, ts: `2026-10-21T10:00:0${seq}.000Z`, data, ...(nodeId ? { nodeId } : {}) } as RunEvent;
}

describe('waitingReviews', () => {
  it('lists the Human-review steps the run is parked on, and nothing once they finish', () => {
    const nodes = [
      { id: 'w', type: 'core.agent', config: {} },
      { id: 'rev', type: 'core.humanReview', config: { instructions: 'Check the note.', allowEdit: true } },
    ];
    const parked = foldRunEvents([ev(1, 'run.started', { kind: 'workflow' }), ev(2, 'node.started', { kind: 'core.humanReview' }, 'rev')]);
    expect(waitingReviews(nodes, parked, (id) => (id === 'rev' ? 'Clinician review' : id))).toEqual([
      { nodeId: 'rev', label: 'Clinician review', instructions: 'Check the note.', allowEdit: true },
    ]);
    const done = foldRunEvents([
      ev(1, 'run.started', { kind: 'workflow' }),
      ev(2, 'node.started', { kind: 'core.humanReview' }, 'rev'),
      ev(3, 'node.completed', { status: 'COMPLETED' }, 'rev'),
    ]);
    expect(waitingReviews(nodes, done, (id) => id)).toEqual([]);
  });
});

describe('HumanReviewPanel', () => {
  const review = { nodeId: 'rev', label: 'Clinician review', instructions: 'Check the note.', allowEdit: true };

  it('shows the waiting review and sends an approval with the comment and edited payload', async () => {
    respond = (call) => {
      if (call.method === 'GET' && call.path === REVIEW_PATH) return Response.json(waiting);
      if (call.method === 'POST' && call.path === `${REVIEW_PATH}/decide`) return Response.json({ runId: 'run-1', nodeId: 'rev', decision: 'approved', signaled: true });
      return undefined;
    };
    const { container } = renderWithProviders(<HumanReviewPanel slug="scribe" runId="run-1" reviews={[review]} />);

    expect(screen.getByRole('heading', { name: /waiting for review/i })).toBeTruthy();
    expect(await screen.findByText('Check the note.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/comment/i), { target: { value: 'Looks right.' } });
    fireEvent.change(screen.getByLabelText(/edited output/i), { target: { value: '{"text":"Edited"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const decide = calls.find((call) => call.method === 'POST')!;
    expect(decide.body).toEqual({ decision: 'approved', comment: 'Looks right.', editedPayload: { text: 'Edited' } });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('does not offer an edited payload when the step does not allow editing, and rejects', async () => {
    respond = (call) => (call.method === 'GET' ? Response.json(waiting) : Response.json({ decision: 'rejected', signaled: true }));
    renderWithProviders(<HumanReviewPanel slug="scribe" runId="run-1" reviews={[{ ...review, allowEdit: false }]} />);
    await screen.findByRole('button', { name: 'Reject' });
    expect(screen.queryByLabelText(/edited output/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ decision: 'rejected' }));
  });

  it('states plainly when the engine could not record the decision', async () => {
    respond = (call) =>
      call.method === 'GET' ? Response.json(waiting) : Response.json({ message: 'Service Unavailable' }, { status: 503 });
    renderWithProviders(<HumanReviewPanel slug="scribe" runId="run-1" reviews={[{ ...review, allowEdit: false }]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/could not be reached.*nothing was recorded/i)));
  });

  it('explains a review it cannot reach instead of a raw status', async () => {
    respond = (call) => (call.method === 'GET' ? Response.json({ message: 'Not found.' }, { status: 404 }) : undefined);
    renderWithProviders(<HumanReviewPanel slug="scribe" runId="run-1" reviews={[review]} />);
    expect(await screen.findByText(/workflow run API/i)).toBeTruthy();
    expect(screen.queryByText(/404/)).toBeNull();
  });

  it('says it is waiting while the step has not opened its review yet', async () => {
    respond = (call) => (call.method === 'GET' ? Response.json({ ...waiting, exists: false }) : undefined);
    renderWithProviders(<HumanReviewPanel slug="scribe" runId="run-1" reviews={[review]} />);
    expect(await screen.findByText(/opening the review/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('TestGuardrailPanel — resume a hold (F-01)', () => {
  const paused = foldRunEvents([
    ev(1, 'run.started', { kind: 'workflow' }),
    ev(2, 'node.started', { kind: 'core.agent', label: 'Note' }, 'n_note'),
    ev(3, 'consultation.read', { consultationId: 'c-9', snapshot: 'node-start', fields: [] }, 'n_note'),
    ev(4, 'run.paused', { reason: 'guardrail_hold', noticeId: 'notice-1', nodeId: 'n_note' }),
  ]);

  it('resumes the hold on the run’s consultation with If-Match', async () => {
    respond = (call) => {
      if (call.method === 'GET' && call.path === '/api/hope/consultations/c-9') return Response.json({ id: 'c-9', version: 4 }, { headers: { etag: '"4"' } });
      return undefined;
    };
    renderWithProviders(<TestGuardrailPanel view={paused} />);
    fireEvent.click(screen.getByRole('button', { name: /exclude flagged items/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const resume = calls.find((call) => call.method === 'POST')!;
    expect(resume.path).toBe('/api/hope/consultations/c-9/guardrail-hold/resume');
    expect(resume.body).toEqual({ noticeId: 'notice-1', resolution: 'item_excluded' });
    expect(resume.headers['if-match']).toBe('"4"');
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('offers no resume when the run has no consultation, and says why', () => {
    const noConsultation = foldRunEvents([
      ev(1, 'run.started', { kind: 'workflow' }),
      ev(2, 'node.started', { kind: 'core.agent' }, 'n_note'),
      ev(3, 'run.paused', { reason: 'guardrail_hold', noticeId: 'notice-1', nodeId: 'n_note' }),
    ]);
    renderWithProviders(<TestGuardrailPanel view={noConsultation} />);
    expect(screen.queryByRole('button', { name: /exclude flagged items/i })).toBeNull();
    expect(screen.getByText(/no test consultation/i)).toBeTruthy();
  });
});
