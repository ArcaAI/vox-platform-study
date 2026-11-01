/**
 * TASK-1114 AC-7 — the log console: auto-follow, pause on scroll-up with a "Jump to latest" pill,
 * level / category filters with a hidden count, search, relative or absolute time, masked JSON per
 * row with Copy, and a masked JSON download.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { foldRunTrace } from '../lib/run-trace';
import type { TraceEnvelope } from '../lib/types';
import { agentRunEvents, workflowRetryEvents } from '../lib/__tests__/fixtures';
import { LogConsole } from '../log-console';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.classList.remove('dark');
});

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

function scroller(): HTMLElement {
  return screen.getByRole('region', { name: 'Log events' });
}

/** happy-dom has no layout: give the scroller a tall content box and a writable scrollTop. */
function fakeScroll(el: HTMLElement, height = 2000) {
  let top = 0;
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => (top = value) });
  return {
    get top() {
      return top;
    },
    scrollTo(value: number) {
      top = value;
      fireEvent.scroll(el);
    },
  };
}

function rowLabels(): string[] {
  return screen.getAllByRole('button', { name: /^(\+\d|\d{2}:)/ }).map((row) => row.textContent ?? '');
}

describe('LogConsole', () => {
  it('lists info-and-above by default, coalesces token deltas, and counts what is hidden', () => {
    render(<LogConsole trace={foldRunTrace(agentRunEvents())} />);
    expect(rowLabels()).toHaveLength(10);
    expect(screen.getByText('1 hidden')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Level'), { target: { value: 'debug' } });
    expect(rowLabels()).toHaveLength(11);
    expect(screen.getByText(/output\.text\.delta/).closest('button')?.textContent).toContain('×2');
  });

  it('filters by level, category and search text', () => {
    render(<LogConsole trace={foldRunTrace(agentRunEvents())} />);
    fireEvent.change(screen.getByLabelText('Level'), { target: { value: 'error' } });
    expect(rowLabels()).toHaveLength(1);
    expect(rowLabels()[0]).toContain('TEXT_PROVIDER_TIMEOUT');
    fireEvent.change(screen.getByLabelText('Level'), { target: { value: 'info' } });

    fireEvent.click(screen.getByRole('button', { name: 'Guardrail' }));
    expect(rowLabels()).toHaveLength(2);
    expect(screen.getByText('9 hidden')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(rowLabels()).toHaveLength(11);

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search events' }), { target: { value: 'model-b' } });
    expect(rowLabels().every((row) => row.includes('model-b'))).toBe(true);
    expect(rowLabels().length).toBe(2);
  });

  it('switches between relative and absolute time', () => {
    render(<LogConsole trace={foldRunTrace(agentRunEvents())} />);
    expect(rowLabels()[1]).toMatch(/^\+0\.084 s/);
    fireEvent.click(screen.getByRole('button', { name: 'Absolute time' }));
    expect(screen.getByRole('button', { name: 'Absolute time' }).getAttribute('aria-pressed')).toBe('true');
    expect(rowLabels()[1]).toMatch(/^\d{2}:\d{2}:\d{2}\.084/);
  });

  it('auto-follows, pauses when scrolled up, then shows "Jump to latest · N new"', () => {
    const events = agentRunEvents();
    const { rerender } = render(<LogConsole trace={foldRunTrace(events.slice(0, 6))} />);
    const scroll = fakeScroll(scroller());

    rerender(<LogConsole trace={foldRunTrace(events.slice(0, 7))} />);
    expect(scroll.top).toBe(2000);

    act(() => scroll.scrollTo(0));
    expect(screen.getByText('Paused because you scrolled up')).toBeTruthy();
    rerender(<LogConsole trace={foldRunTrace(events)} />);
    expect(scroll.top).toBe(0);
    const pill = screen.getByRole('button', { name: 'Jump to latest · 4 new' });

    fireEvent.click(pill);
    expect(scroll.top).toBe(2000);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
  });

  it('expands a row to masked JSON with Copy', async () => {
    render(<LogConsole trace={foldRunTrace(workflowRetryEvents())} />);
    const row = screen.getByRole('button', { name: /data\.bound/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    const panel = document.getElementById(row.getAttribute('aria-controls') ?? '')!;
    expect(panel.textContent).toContain('"input": "text"');
    expect(panel.textContent).not.toContain('secret');
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Copy JSON' }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String(writeText.mock.calls[0]![0])).not.toContain('secret');
  });

  it('selects a row\'s step from a keyboard-reachable button in the expanded row; no double-click toggle (review U-minor)', () => {
    const onSelectNode = vi.fn();
    render(<LogConsole trace={foldRunTrace(workflowRetryEvents())} onSelectNode={onSelectNode} />);
    const row = screen.getByRole('button', { name: /data\.bound/ });
    fireEvent.doubleClick(row);
    expect(onSelectNode).not.toHaveBeenCalled();
    fireEvent.click(row);
    const panel = document.getElementById(row.getAttribute('aria-controls') ?? '')!;
    const selectStep = within(panel).getByRole('button', { name: /Select step/ });
    expect(selectStep.getAttribute('tabindex')).not.toBe('-1');
    fireEvent.click(selectStep);
    expect(onSelectNode).toHaveBeenCalledWith('n_ner');
  });

  it('pauses auto-follow when a row is expanded (review U-minor)', () => {
    const events = agentRunEvents();
    const { rerender } = render(<LogConsole trace={foldRunTrace(events.slice(0, 6))} />);
    const scroll = fakeScroll(scroller());
    rerender(<LogConsole trace={foldRunTrace(events.slice(0, 7))} />);
    expect(scroll.top).toBe(2000);
    act(() => scroll.scrollTo(1990));
    fireEvent.click(screen.getAllByRole('button', { name: /model\.request/ })[0]!);
    rerender(<LogConsole trace={foldRunTrace(events)} />);
    expect(scroll.top).toBe(1990);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeTruthy();
  });

  it('renders its heading at the requested level (review U-minor)', () => {
    render(<LogConsole trace={foldRunTrace(agentRunEvents())} headingLevel={4} />);
    expect(screen.getByRole('heading', { name: 'Log' }).tagName).toBe('H4');
    cleanup();
    render(<LogConsole trace={foldRunTrace(agentRunEvents())} />);
    expect(screen.getByRole('heading', { name: 'Log' }).tagName).toBe('H3');
  });

  it('downloads the whole log as masked JSON', async () => {
    let saved: Blob | undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      saved = blob as Blob;
      return 'blob:log';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<LogConsole trace={foldRunTrace(agentRunEvents())} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download JSON (masked)' }));
    expect(click).toHaveBeenCalledTimes(1);
    const text = await saved!.text();
    const parsed = JSON.parse(text) as TraceEnvelope[];
    expect(parsed).toHaveLength(12);
    expect(text).not.toContain('symptoms');
    expect(text).toContain('TEXT_PROVIDER_TIMEOUT');
  });

  it('has no axe violations in either theme', async () => {
    const { container } = render(<LogConsole trace={foldRunTrace(agentRunEvents())} />);
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
