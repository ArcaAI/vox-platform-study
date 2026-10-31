/**
 * TASK-1114 AC-12 — run state is announced through a polite live region: state changes only,
 * never tokens, and a pause control holds announcements until resumed.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { foldRunTrace } from '../lib/run-trace';
import { agentRunEvents } from '../lib/__tests__/fixtures';
import { RunStateAnnouncer } from '../run-state-announcer';

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('dark');
});

const events = agentRunEvents();

function region() {
  return screen.getByRole('status');
}

describe('RunStateAnnouncer', () => {
  it('is a polite live region that announces state changes', () => {
    const { rerender } = render(<RunStateAnnouncer trace={null} />);
    expect(region().getAttribute('aria-live')).toBe('polite');
    expect(region().textContent).toBe('');
    rerender(<RunStateAnnouncer trace={foldRunTrace(events.slice(0, 2))} />);
    expect(region().textContent).toBe('Run started');
    rerender(<RunStateAnnouncer trace={foldRunTrace(events)} />);
    expect(region().textContent).toBe('Run completed in 11.6 s');
  });

  it('never announces tokens: streaming events leave the region unchanged', () => {
    const { rerender } = render(<RunStateAnnouncer trace={foldRunTrace(events.slice(0, 6))} />);
    rerender(<RunStateAnnouncer trace={foldRunTrace(events.slice(0, 8))} />);
    expect(region().textContent).toBe('Run started');
    expect(region().textContent).not.toContain('Subjective');
  });

  it('announces failure, cancel and reconnecting', () => {
    const failed = [...events.slice(0, 3), { seq: 4, runId: 'r', type: 'run.failed', ts: events[2]!.ts, data: { status: 'FAILED', durationMs: 900, error: { code: 'ALL_MODELS_FAILED', message: 'x' } } }];
    const { rerender } = render(<RunStateAnnouncer trace={foldRunTrace(failed)} />);
    expect(region().textContent).toBe('Run failed: ALL_MODELS_FAILED');
    rerender(<RunStateAnnouncer trace={foldRunTrace(events.slice(0, 3))} connection="reconnecting" />);
    expect(region().textContent).toBe('Live stream interrupted. Reconnecting.');
    const cancelled = [...events.slice(0, 3), { seq: 4, runId: 'r', type: 'run.cancelled', ts: events[2]!.ts, data: { status: 'CANCELED', durationMs: 900 } }];
    rerender(<RunStateAnnouncer trace={foldRunTrace(cancelled)} />);
    expect(region().textContent).toBe('Run cancelled');
  });

  it('holds announcements while paused and gives the latest on resume', () => {
    const { rerender } = render(<RunStateAnnouncer trace={foldRunTrace(events.slice(0, 2))} />);
    const pause = screen.getByRole('button', { name: 'Pause announcements' });
    fireEvent.click(pause);
    expect(pause.getAttribute('aria-pressed')).toBe('true');
    rerender(<RunStateAnnouncer trace={foldRunTrace(events)} />);
    expect(region().textContent).toBe('Run started');
    fireEvent.click(pause);
    expect(region().textContent).toBe('Run completed in 11.6 s');
  });

  it('has no axe violations in either theme', async () => {
    const { container } = render(<RunStateAnnouncer trace={foldRunTrace(events)} />);
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
