/**
 * TASK-1114 AC-2 (+ Inspector-States) — the Run Inspector updates live as events arrive, Stop
 * cancels, partial output stays after a failure or cancel, and every state of the board renders:
 * empty, loading (skeleton, never a spinner), failed, cancelled, reconnecting / resync.
 */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { foldRunTrace } from '../lib/run-trace';
import type { TraceEnvelope } from '../lib/types';
import { agentRunEvents, RUN_START_EPOCH } from '../lib/__tests__/fixtures';
import { RunInspector } from '../run-inspector';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove('dark');
});

const events = agentRunEvents();
const at = (ms: number) => new Date(RUN_START_EPOCH + ms).toISOString();

function treeItems() {
  return within(screen.getByRole('tree', { name: 'Run spans' })).getAllByRole('treeitem');
}

/** Radix tabs activate on focus (automatic mode); focus then click mirrors a real click. */
function selectTab(name: string | RegExp) {
  const tab = screen.getByRole('tab', { name });
  fireEvent.focus(tab);
  fireEvent.click(tab);
}

function summary() {
  return screen.getByRole('region', { name: 'Run summary' });
}

function logRows() {
  return within(screen.getByRole('region', { name: 'Log events' })).getAllByRole('button');
}

describe('RunInspector', () => {
  it('updates the tree, header and log live as events arrive', () => {
    const { rerender } = renderWithProviders(<RunInspector trace={foldRunTrace(events.slice(0, 4))} />);
    expect(within(summary()).getByText('Running')).toBeTruthy();
    const before = treeItems().length;
    const rowsBefore = logRows().length;
    rerender(<RunInspector trace={foldRunTrace(events)} />);
    expect(treeItems().length).toBeGreaterThan(before);
    expect(logRows().length).toBeGreaterThan(rowsBefore);
    expect(within(summary()).getByText('Completed')).toBeTruthy();
    expect(within(summary()).getByText('$0.004 est.')).toBeTruthy();
  });

  it('calls Stop while running and Re-run once finished', () => {
    const onStop = vi.fn();
    const onRerun = vi.fn();
    const { rerender } = renderWithProviders(<RunInspector trace={foldRunTrace(events.slice(0, 7))} onStop={onStop} onRerun={onRerun} />);
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /Re-run/ })).toBeNull();
    rerender(<RunInspector trace={foldRunTrace(events)} onStop={onStop} onRerun={onRerun} />);
    expect(screen.queryByRole('button', { name: /Stop/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Re-run/ }));
    expect(onRerun).toHaveBeenCalledTimes(1);
  });

  it('keeps partial output after run.failed and offers the failing span', () => {
    const failed: TraceEnvelope[] = [
      ...events.slice(0, 8),
      { seq: 9, runId: 'run_agent_1', type: 'run.failed', ts: at(9100), data: { status: 'FAILED', durationMs: 9100, error: { code: 'ALL_MODELS_FAILED', message: 'All models failed' } } },
    ];
    const onSelectSpan = vi.fn();
    renderWithProviders(<RunInspector trace={foldRunTrace(failed)} onSelectSpan={onSelectSpan} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('ALL_MODELS_FAILED');
    expect(alert.textContent).toContain('Partial output kept');
    selectTab('Input / Output');
    expect(document.body.textContent).not.toContain('Subjective');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(screen.getByText(/Subjective: symptoms\./)).toBeTruthy();
    fireEvent.click(within(alert).getByRole('button', { name: 'Open the failing span' }));
    expect(onSelectSpan).toHaveBeenCalledWith('node:agent/a1/c1');
  });

  it('shows the cancelled state with the tokens that still count', () => {
    const cancelled: TraceEnvelope[] = [...events.slice(0, 9), { seq: 10, runId: 'run_agent_1', type: 'run.cancelled', ts: at(11300), data: { status: 'CANCELED', durationMs: 11300 } }];
    renderWithProviders(<RunInspector trace={foldRunTrace(cancelled)} />);
    expect(screen.getByText('Stopped by you')).toBeTruthy();
    expect(screen.getByText(/Cancelled at 11\.3 s/)).toBeTruthy();
    expect(screen.getByText(/Tokens used before the stop still count/)).toBeTruthy();
  });

  it('shows the reconnecting and resync banners', () => {
    const resynced: TraceEnvelope[] = [...events.slice(0, 6), { seq: 30, runId: 'run_agent_1', type: 'run.resync', ts: at(9000), data: { reason: 'gap', snapshot: { status: 'RUNNING', lastSeq: 29, nodes: {}, outputs: {} } } }];
    renderWithProviders(<RunInspector trace={foldRunTrace(resynced)} connection="reconnecting" />);
    expect(screen.getByText('Live stream interrupted')).toBeTruthy();
    expect(screen.getByText(/updates resume from event 31/)).toBeTruthy();
    expect(screen.getByText(/Some events were trimmed/)).toBeTruthy();
  });

  it('renders the empty state with a Run action, and a skeleton while loading', () => {
    const onRun = vi.fn();
    const { rerender, container } = renderWithProviders(<RunInspector trace={null} onRun={onRun} />);
    expect(screen.getByText('Run a test to see its trace')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Run test/ }));
    expect(onRun).toHaveBeenCalledTimes(1);
    // The shortcut is the host's: none is claimed unless the host binds one and names it.
    expect(screen.queryByText('⌘ ↵')).toBeNull();
    rerender(<RunInspector trace={null} onRun={onRun} runShortcutHint="Ctrl ↵" />);
    expect(within(screen.getByRole('button', { name: /Run test/ })).getByText('Ctrl ↵')).toBeTruthy();
    rerender(<RunInspector trace={null} loading />);
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(3);
    expect(container.querySelector('[data-slot="spinner"]')).toBeNull();
  });

  it('selects a span from the tree and shows its detail; the waterfall tab shows a legend', () => {
    renderWithProviders(<RunInspector trace={foldRunTrace(events)} />);
    fireEvent.click(treeItems().find((item) => item.textContent?.includes('attempt 2'))!);
    selectTab('Model');
    expect(screen.getByRole('list', { name: 'Fallback chain' })).toBeTruthy();
    selectTab('Waterfall');
    const legend = screen.getByRole('list', { name: 'Waterfall legend' });
    expect(within(legend).getByText('First token')).toBeTruthy();
    expect(within(legend).getByText('Failed attempt')).toBeTruthy();
  });

  it('a log row\'s "Select step" selects the span of its node (canvas ↔ log sync)', () => {
    const onSelectSpan = vi.fn();
    const trace = foldRunTrace(events);
    const nodeSpan = Object.values(trace.spans).find((s) => s.kind === 'node' && s.nodeId === 'agent')!;
    renderWithProviders(<RunInspector trace={trace} onSelectSpan={onSelectSpan} />);
    const row = logRows().find((button) => button.textContent?.includes('model.response'))!;
    fireEvent.click(row);
    fireEvent.click(screen.getByRole('button', { name: /Select step/ }));
    expect(onSelectSpan).toHaveBeenCalledWith(nodeSpan.id);
  });

  it('renders its own section heading at headingLevel, with the Log heading one level below (review U-minor)', () => {
    renderWithProviders(<RunInspector trace={foldRunTrace(events)} headingLevel={2} />);
    expect(screen.getByRole('heading', { name: 'Run inspector' }).tagName).toBe('H2');
    expect(screen.getByRole('heading', { name: 'Log' }).tagName).toBe('H3');
    cleanup();
    renderWithProviders(<RunInspector trace={null} headingLevel={3} />);
    expect(screen.getByRole('heading', { name: 'Run inspector' }).tagName).toBe('H3');
  });

  it('keeps today\'s headings when no headingLevel is given', () => {
    renderWithProviders(<RunInspector trace={foldRunTrace(events)} />);
    expect(screen.queryByRole('heading', { name: 'Run inspector' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Log' }).tagName).toBe('H3');
  });

  it('keeps one live region for its lifetime: a run that starts after the empty state is announced (review U-5)', () => {
    const { rerender } = renderWithProviders(<RunInspector trace={null} />);
    const regionBefore = screen.getByRole('status');
    expect(regionBefore.textContent).toBe('');
    rerender(<RunInspector trace={foldRunTrace(events.slice(0, 4))} />);
    const regionAfter = screen.getByRole('status');
    expect(regionAfter).toBe(regionBefore);
    expect(regionAfter.textContent).toBe('Run started');
  });

  it('keeps Pause across runs, and offers no invisible focusable Pause in the empty or loading state (review U-5)', () => {
    const { rerender, container } = renderWithProviders(<RunInspector trace={foldRunTrace(events.slice(0, 4))} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause announcements' }));
    rerender(<RunInspector trace={null} />);
    expect(screen.queryByRole('button', { name: 'Pause announcements' })).toBeNull();
    rerender(<RunInspector trace={null} loading />);
    expect(screen.queryByRole('button', { name: 'Pause announcements' })).toBeNull();
    expect(container.querySelector('.sr-only button')).toBeNull();
    rerender(<RunInspector trace={foldRunTrace(events)} />);
    expect(screen.getByRole('button', { name: 'Pause announcements' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Run started');
  });

  it('has no axe violations in the empty state, either theme', async () => {
    const { container } = renderWithProviders(<RunInspector trace={null} onRun={() => {}} />);
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations in either theme', async () => {
    const { container } = renderWithProviders(<RunInspector trace={foldRunTrace(events)} onRerun={() => {}} />);
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
