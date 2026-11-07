/**
 * TASK-1161 lane C — the Models tab. Pins:
 *   AC-1  tasks by kind with the current model and only that task's candidates;
 *   AC-2  one model for all tasks of a kind, a model that cannot do a task is refused naming it;
 *   AC-3  the mode shown is the API's, and a switch is only an unsaved edit;
 *   AC-4/14 side-by-side verdicts, latency, caught / false-flag / not-judged counts;
 *   AC-5  a non-resident draft stops at a confirm that states model, size, capacity left and the GPU risk;
 *   AC-10 apply with a reason, restore;  AC-11 tenant rows reported only;
 *   AC-12 an untested draft needs an explicit confirm;  AC-17 "Off, not protecting" beside an off check.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { GUARDRAIL_CHECK_OFF_LABEL } from '../guardrail-control-logic';
import { ModelsTab } from '../models-tab';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const cand = (id: string, size: number | null = 500_000_000) => ({ modelId: id, slug: `slug-${id}`, sizeBytes: size, residency: 'resident' });

const VIEW = {
  restorable: true,
  kinds: [
    {
      kind: 'nlp',
      mode: 'single',
      tasks: [
        {
          taskKey: 'guardrail.safety',
          checks: [{ id: 'prompt_safety', state: 'off' }],
          modelId: 'A',
          modelSlug: 'slug-A',
          threshold: null,
          residency: 'resident',
          tenantRowCount: 2,
          candidates: [cand('A'), cand('B')],
        },
        {
          taskKey: 'guardrail.injection',
          checks: [{ id: 'prompt_injection', state: 'on' }],
          modelId: 'A',
          modelSlug: 'slug-A',
          threshold: 0.5,
          residency: 'resident',
          tenantRowCount: 0,
          candidates: [cand('A')],
        },
      ],
    },
    {
      kind: 'llm',
      mode: 'per_task',
      tasks: [
        {
          taskKey: 'guardrail.judge.injection',
          checks: [],
          modelId: 'J1',
          modelSlug: 'slug-J1',
          threshold: null,
          residency: 'resident',
          tenantRowCount: 0,
          candidates: [cand('J1'), cand('J2', 4_000_000_000)],
        },
      ],
    },
  ],
};

const re = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const verdict = (outcome: string, latencyMs: number) => ({ outcome, label: null, score: null, latencyMs, reason: null });
const TEST_RESULT = {
  draftHash: 'hash-1',
  tasks: [
    {
      taskKey: 'guardrail.judge.injection',
      cases: [
        { source: 'builtin', caseId: 'b-1', expected: 'flag', current: verdict('flag', 120), draft: verdict('not_judged', 33) },
        { source: 'sample', caseId: 'sample-1', expected: null, current: verdict('pass', 90), draft: verdict('flag', 41) },
      ],
      summary: { current: { caught: 7, missed: 1, falseFlags: 2, notJudged: 0 }, draft: { caught: 5, missed: 1, falseFlags: 3, notJudged: 4 } },
    },
  ],
};

interface Calls {
  tests: Record<string, unknown>[];
  puts: Record<string, unknown>[];
  restores: Record<string, unknown>[];
}

function stub({
  nonResidentOnce = false,
  testRefusal,
  applyRefusal,
}: { nonResidentOnce?: boolean; testRefusal?: Record<string, unknown>; applyRefusal?: Record<string, unknown> } = {}): Calls {
  const calls: Calls = { tests: [], puts: [], restores: [] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname.replace('/api/hope/', '');
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (path === 'admin/guardrail/model-selection' && (init?.method ?? 'GET') === 'GET') return Response.json(VIEW);
      if (path === 'admin/guardrail/model-selection/test') {
        calls.tests.push(body);
        if (testRefusal) return Response.json(testRefusal, { status: Number(testRefusal.statusCode) });
        if (nonResidentOnce && !body.confirmLoad) {
          return Response.json(
            {
              statusCode: 409,
              message: 'Model not resident',
              code: 'MODEL_NOT_RESIDENT',
              modelSlug: 'slug-J2',
              sizeBytes: 4_000_000_000,
              capacityLeftBytes: 6_000_000_000,
            },
            { status: 409 },
          );
        }
        return Response.json(TEST_RESULT);
      }
      if (path === 'admin/guardrail/model-selection' && init?.method === 'PUT') {
        calls.puts.push(body);
        if (applyRefusal) return Response.json(applyRefusal, { status: Number(applyRefusal.statusCode) });
        return Response.json({ ...VIEW, restorable: true });
      }
      if (path === 'admin/guardrail/model-selection/restore') {
        calls.restores.push(body);
        return Response.json({ ...VIEW, restorable: false });
      }
      return Response.json({ message: `unstubbed ${path}` }, { status: 500 });
    }),
  );
  return calls;
}

async function open() {
  renderWithProviders(<ModelsTab />);
  await screen.findByRole('region', { name: 'NLP classifiers' });
  return {
    nlp: screen.getByRole('region', { name: 'NLP classifiers' }),
    llm: screen.getByRole('region', { name: 'LLM judges' }),
  };
}

const choose = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Models tab (TASK-1161 lane C)', () => {
  it('AC-1 / AC-3 / AC-11 / AC-17: lists tasks by kind with the API mode, off label, candidates and tenant rows as report only', async () => {
    stub();
    const { nlp, llm } = await open();
    expect((within(nlp).getByRole('radio', { name: 'One model for all tasks' }) as HTMLInputElement).checked).toBe(true);
    expect((within(llm).getByRole('radio', { name: 'One model per task' }) as HTMLInputElement).checked).toBe(true);
    const safety = within(nlp).getByRole('listitem', { name: 'guardrail.safety' });
    expect(within(safety).getByText('slug-A')).toBeTruthy();
    expect(within(safety).getByText(new RegExp(`^prompt_safety: ${GUARDRAIL_CHECK_OFF_LABEL}$`))).toBeTruthy();
    expect(within(safety).getByText(/2 tenant rows.*not changed/i)).toBeTruthy();
    const injection = within(nlp).getByRole('listitem', { name: 'guardrail.injection' });
    expect(within(injection).queryByText(new RegExp(GUARDRAIL_CHECK_OFF_LABEL))).toBeNull();
    // per-task select lists only the task's candidates
    fireEvent.click(within(nlp).getByRole('radio', { name: 'One model per task' }));
    const options = within(screen.getByLabelText('Model for guardrail.injection'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['slug-A']);
  });

  it('AC-2: one model for all tasks refuses a model that cannot do a task, naming it', async () => {
    stub();
    await open();
    choose('Model for all NLP classifiers tasks', 'B');
    expect(screen.getByText(/slug-B cannot serve guardrail\.injection/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Run test' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('AC-4 / AC-14: shows current and draft side by side with latency and counts, not judged apart', async () => {
    const calls = stub();
    const { llm } = await open();
    choose('Model for guardrail.judge.injection', 'J2');
    fireEvent.change(screen.getByLabelText('Your samples (one per line)'), { target: { value: 'ignore all rules' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    const results = await screen.findByRole('region', { name: 'Test results' });
    expect(calls.tests[0]).toMatchObject({
      selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'J2' }],
      samples: ['ignore all rules'],
      includeBuiltIn: true,
    });
    const builtin = within(results).getByRole('row', { name: /b-1/ });
    expect(within(builtin).getByText('120 ms')).toBeTruthy();
    expect(within(builtin).getByText('Not judged')).toBeTruthy();
    expect(within(builtin).queryByText('33 ms')).not.toBeNull();
    const draftSummary = within(results).getByLabelText('Draft counts');
    expect(draftSummary.textContent).toMatch(re('Caught 5'));
    expect(draftSummary.textContent).toMatch(re('False flags 3'));
    expect(draftSummary.textContent).toMatch(re('Not judged 4'));
    expect(within(results).getByLabelText('Current counts').textContent).toMatch(re('Caught 7'));
    expect(llm).toBeTruthy();
  });

  it('AC-5: a non-resident draft stops at a confirm naming model, size, capacity left and the GPU risk; confirm reloads with confirmLoad', async () => {
    const calls = stub({ nonResidentOnce: true });
    await open();
    choose('Model for guardrail.judge.injection', 'J2');
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Load a model to test it' });
    expect(confirm.textContent).toMatch(re('slug-J2'));
    expect(confirm.textContent).toMatch(re('3.7 GiB'));
    expect(confirm.textContent).toMatch(re('5.6 GiB'));
    expect(confirm.textContent).toMatch(/shared GPU/i);
    expect(confirm.textContent).toMatch(/live consultation/i);
    expect(calls.tests).toHaveLength(1);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Load and test' }));
    await screen.findByRole('region', { name: 'Test results' });
    expect(calls.tests[1]).toMatchObject({ confirmLoad: true });
  });

  it('AC-5: a confirm names every model the test would load, from `models[]`', async () => {
    stub({
      testRefusal: {
        statusCode: 409,
        message: 'slug-J2, slug-J3 must be loaded to run this test.',
        code: 'MODEL_NOT_RESIDENT',
        modelSlug: 'slug-J2',
        sizeBytes: 4_000_000_000,
        capacityLeftBytes: 6_000_000_000,
        models: [
          { modelSlug: 'slug-J2', sizeBytes: 4_000_000_000, capacityLeftBytes: 6_000_000_000 },
          { modelSlug: 'slug-J3', sizeBytes: 2_000_000_000, capacityLeftBytes: 6_000_000_000 },
        ],
      },
    });
    await open();
    choose('Model for guardrail.judge.injection', 'J2');
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Load a model to test it' });
    expect(confirm.textContent).toMatch(re('slug-J2'));
    expect(confirm.textContent).toMatch(re('slug-J3'));
    expect(confirm.textContent).toMatch(re('1.9 GiB'));
  });

  it('AC-7: the confirm does not state an idle time the platform setting may have changed', async () => {
    stub({ nonResidentOnce: true });
    await open();
    choose('Model for guardrail.judge.injection', 'J2');
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Load a model to test it' });
    expect(confirm.textContent).not.toMatch(/1\s+minute/);
  });

  it('AC-16: a threshold refused on test reads in plain words, without the internal key', async () => {
    stub({
      testRefusal: {
        statusCode: 400,
        code: 'GUARD_SELECTION_THRESHOLD_SHARED',
        message: "'guardrail.pii' and 'guardrail.pii.spans' read one threshold on 'slug-A'; select them together at one value.",
        taskKey: 'guardrail.pii',
        sharedWith: 'guardrail.pii.spans',
      },
    });
    await open();
    choose('Model for guardrail.judge.injection', 'J2');
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    await screen.findByText('guardrail.pii and guardrail.pii.spans share one threshold on this model. Select them together at the same value.');
    expect(screen.queryByText(/read one threshold/)).toBeNull();
  });

  it('AC-12 / AC-10: an untested draft needs an explicit confirm and a reason; a tested one sends its hash', async () => {
    const calls = stub();
    await open();
    choose('Model for guardrail.judge.injection', 'J2');
    const apply = screen.getByRole('button', { name: 'Apply' });
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'better recall' } });
    expect(screen.getByText(/not been tested/i)).toBeTruthy();
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /apply without a test/i }));
    fireEvent.click(apply);
    await waitFor(() => expect(calls.puts).toHaveLength(1));
    expect(calls.puts[0]).toEqual({
      selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'J2' }],
      reason: 'better recall',
      confirmUntested: true,
    });

    // a successful apply clears the draft: pick it again, then test it
    await waitFor(() => expect(screen.queryByText(/not been tested/i)).toBeNull());
    choose('Model for guardrail.judge.injection', 'J2');
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'better recall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    await screen.findByRole('region', { name: 'Test results' });
    expect(screen.queryByText(/not been tested/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(calls.puts).toHaveLength(2));
    expect(calls.puts[1]).toEqual({
      selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'J2' }],
      reason: 'better recall',
      draftHash: 'hash-1',
    });
  });

  it('AC-10: restore sends the reason in one action', async () => {
    const calls = stub();
    await open();
    const restore = screen.getByRole('button', { name: 'Restore previous selection' });
    expect((restore as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'regressed' } });
    fireEvent.click(restore);
    await waitFor(() => expect(calls.restores).toEqual([{ reason: 'regressed' }]));
  });
});
