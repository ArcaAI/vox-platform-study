/**
 * TASK-1079 U1 — `selectMode`: `'toggle'` (default) keeps the expand/collapse header plus a separate
 * select button; `'row'` makes the whole row the selection target (one real button with
 * `aria-pressed`, no chevron, no check button, content always shown).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import * as axeMatchers from 'vitest-axe/matchers';

import { HistoryTimelineList } from '../history-timeline-list';
import type { TimelineItemModel } from '../types';

expect.extend(axeMatchers);

beforeAll(() => {
  if (!('ResizeObserver' in globalThis)) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Element.prototype.getBoundingClientRect = function () {
    return { width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  for (const [prop, value] of [
    ['clientHeight', 600],
    ['clientWidth', 800],
    ['offsetHeight', 100],
    ['offsetWidth', 800],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value });
  }
});

afterEach(() => {
  cleanup();
});

const item = (id: string, title: string, defaultExpanded = false): TimelineItemModel => ({
  id,
  title,
  timestamp: '2026-10-01T09:00:00Z',
  variant: 'custom',
  content: {
    type: 'custom',
    render: () => (
      <div>
        <p>{`Preview of ${title}`}</p>
        <a href="#x">Open trace</a>
      </div>
    ),
  },
  defaultExpanded,
});

const ITEMS = [item('a', 'Pre-summary'), item('b', 'Note')];

describe('HistoryTimelineList selectMode', () => {
  it("defaults to 'toggle': the header expands/collapses and selection is a separate check button", () => {
    const onItemSelect = vi.fn();
    render(<HistoryTimelineList items={ITEMS} onItemSelect={onItemSelect} />);
    expect(screen.getByRole('button', { name: 'Expand Pre-summary' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Select Pre-summary' }));
    expect(onItemSelect).toHaveBeenCalledWith('a');
  });

  it("'row' renders one selection button per row, no expand toggle and no check button", () => {
    render(<HistoryTimelineList items={ITEMS} onItemSelect={vi.fn()} selectMode="row" selectedId="b" />);
    expect(screen.queryByRole('button', { name: /^expand/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^select /i })).toBeNull();
    expect(document.querySelector('[data-slot="timeline-item-select"]')).toBeNull();
    const rows = screen.getAllByRole('article');
    const selectButtons = rows.map((row) => within(row).getByRole('button', { pressed: row.getAttribute('data-selected') === 'true' }));
    expect(selectButtons).toHaveLength(2);
    expect(selectButtons[1].getAttribute('aria-pressed')).toBe('true');
    expect(selectButtons[0].getAttribute('aria-pressed')).toBe('false');
    // The accessible name is the visible row heading text (label-in-name, WCAG 2.5.3).
    expect(selectButtons[0].textContent).toContain('Pre-summary');
  });

  it("'row' always shows the row content (non-collapsible)", () => {
    render(<HistoryTimelineList items={ITEMS} onItemSelect={vi.fn()} selectMode="row" />);
    expect(screen.getByText('Preview of Pre-summary')).toBeTruthy();
    expect(screen.getByText('Preview of Note')).toBeTruthy();
  });

  it("'row' selects when the header button or anywhere in the row body is clicked", () => {
    const onItemSelect = vi.fn();
    render(<HistoryTimelineList items={ITEMS} onItemSelect={onItemSelect} selectMode="row" />);
    const [first, second] = screen.getAllByRole('article');
    fireEvent.click(within(first).getByRole('button'));
    expect(onItemSelect).toHaveBeenLastCalledWith('a');
    fireEvent.click(within(second).getByText('Preview of Note'));
    expect(onItemSelect).toHaveBeenLastCalledWith('b');
    expect(onItemSelect).toHaveBeenCalledTimes(2);
  });

  it("'row' leaves interactive content inside the row alone (a link does not select)", () => {
    const onItemSelect = vi.fn();
    render(<HistoryTimelineList items={ITEMS} onItemSelect={onItemSelect} selectMode="row" />);
    fireEvent.click(within(screen.getAllByRole('article')[0]).getByRole('link', { name: 'Open trace' }));
    expect(onItemSelect).not.toHaveBeenCalled();
  });

  it("'row' selects with Enter and Space on the focused row", () => {
    const onItemSelect = vi.fn();
    render(<HistoryTimelineList items={ITEMS} onItemSelect={onItemSelect} selectMode="row" />);
    const [first, second] = screen.getAllByRole('article');
    first.focus();
    fireEvent.keyDown(first, { key: 'Enter' });
    expect(onItemSelect).toHaveBeenLastCalledWith('a');
    fireEvent.keyDown(second, { key: ' ' });
    expect(onItemSelect).toHaveBeenLastCalledWith('b');
  });

  it("'row' passes axe", async () => {
    const { container } = render(<HistoryTimelineList items={ITEMS} onItemSelect={vi.fn()} selectMode="row" selectedId="a" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
