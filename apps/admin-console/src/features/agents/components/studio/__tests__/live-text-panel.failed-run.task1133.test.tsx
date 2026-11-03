/**
 * TASK-1133 (F-18) — a Live run that settles FAILED says why: the gateway's fixed code and message,
 * and the prompt values the form left empty by name (the likeliest cause of an INPUT_INVALID run).
 * The agent's required values are the ones UAT hit: a `trigger.context.*` binding and a context read.
 */
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { GatewayError } from '@/shared/api';
import type { LiveRunOutcome } from '../../task-panels';
import type { StudioRunBridge } from '../bridge';
import { LiveTextPanel } from '../live-text-panel';
import { agentRow } from './studio-harness';

const REQUIRED = ['context.safe_age', 'trigger.context.pre_summary_text'];

function harness(requiredVariables: string[] = REQUIRED) {
  let finish!: (outcome: LiveRunOutcome) => void;
  let fail!: (error: unknown) => void;
  const startLiveRun = vi.fn(
    () =>
      new Promise<LiveRunOutcome>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      }),
  );
  let run: (() => void) | null = null;
  const studio: StudioRunBridge = { registerRun: (next) => (run = next), registerStop: () => {}, registerRerun: () => {}, onRunningChange: () => {}, onTrace: () => {} };
  const agent = agentRow({ status: 'PUBLISHED', isActive: true, requiredVariables } as never);
  const view = renderWithProviders(<LiveTextPanel agent={agent} studio={studio} startLiveRun={startLiveRun} trace={null} />);
  return {
    ...view,
    startLiveRun,
    typeMessage: (value: string) => fireEvent.change(screen.getByLabelText('Message'), { target: { value } }),
    fill: (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } }),
    run: () => act(() => run?.()),
    finish: (outcome: LiveRunOutcome) => act(async () => finish(outcome)),
    reject: (error: unknown) => act(async () => fail(error)),
  };
}

const INPUT_INVALID = { code: 'INPUT_INVALID', message: 'The run input does not match its schema.' };

afterEach(() => {
  vi.clearAllMocks();
  cleanup();
});

describe('LiveTextPanel — a failed run (F-18)', () => {
  it('shows the failure code and the gateway message, not an empty Output', async () => {
    const view = harness();
    view.typeMessage('Summarise the visit');
    view.run();
    await view.finish({ runId: 'r-1', status: 'FAILED', output: null, error: INPUT_INVALID });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The run input does not match its schema. (INPUT_INVALID)');
    expect(alert.textContent).not.toContain('INPUT_INVALID: ');
    expect(screen.queryByRole('region', { name: 'Output' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('a failed run without an error still says it failed', async () => {
    const view = harness();
    view.typeMessage('Summarise the visit');
    view.run();
    await view.finish({ runId: 'r-1', status: 'FAILED', output: null });
    expect((await screen.findByRole('alert')).textContent).toMatch(/the run failed/i);
  });

  it('names the prompt values the form left empty, by the path the prompt reads', async () => {
    const view = harness();
    view.typeMessage('Summarise the visit');
    view.run();
    await view.finish({ runId: 'r-1', status: 'FAILED', output: null, error: INPUT_INVALID });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('INPUT_INVALID');
    const items = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toEqual(expect.arrayContaining(['context.safe_age', 'trigger.context.pre_summary_text']));
    expect(await axe(view.container)).toHaveNoViolations();
  });

  it('lists only what is still empty', async () => {
    const view = harness();
    view.typeMessage('Summarise the visit');
    view.fill('context.safe_age', '54');
    view.run();
    await view.finish({ runId: 'r-1', status: 'FAILED', output: null, error: INPUT_INVALID });

    await screen.findByRole('alert');
    const items = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toEqual(['trigger.context.pre_summary_text']);
  });

  it('every value filled: the failure shows its code and no empty-value list', async () => {
    const view = harness();
    view.typeMessage('Summarise the visit');
    view.fill('context.safe_age', '54');
    view.fill('trigger.context.pre_summary_text', 'prior notes');
    view.run();
    await view.finish({ runId: 'r-1', status: 'FAILED', output: null, error: { code: 'GUARDRAIL_BLOCKED', message: 'A safety check stopped the run.' } });

    expect((await screen.findByRole('alert')).textContent).toContain('A safety check stopped the run. (GUARDRAIL_BLOCKED)');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('a failure that cannot come from empty values does not blame them', async () => {
    const view = harness();
    view.typeMessage('Summarise the visit');
    view.run();
    await view.finish({ runId: 'r-1', status: 'FAILED', output: null, error: { code: 'GUARDRAIL_BLOCKED', message: 'A safety check stopped the run.' } });

    expect((await screen.findByRole('alert')).textContent).toContain('GUARDRAIL_BLOCKED');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('a call the gateway refuses with its own missing-variable list keeps the gateway names', async () => {
    const view = harness();
    view.typeMessage('Summarise the visit');
    view.run();
    await view.reject(new GatewayError(400, 'missing', 'Bad Request', { code: 'PROMPT_VARIABLES_MISSING', missingVariables: ['context.pre_summary_text'] }));

    await screen.findByRole('alert');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['context.pre_summary_text']);
  });
});
