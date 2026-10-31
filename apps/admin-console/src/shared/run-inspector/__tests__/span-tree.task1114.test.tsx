/**
 * TASK-1114 AC-12 — the span tree is a WAI-ARIA treeview: one tab stop, arrow keys move and
 * expand/collapse, Home/End jump, Enter selects. Status is text, never colour alone.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { foldRunTrace } from '../lib/run-trace';
import { agentRunEvents } from '../lib/__tests__/fixtures';
import { SpanTree } from '../span-tree';

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('dark');
});

const trace = foldRunTrace(agentRunEvents());

function items() {
  return screen.getAllByRole('treeitem');
}

function focused() {
  return document.activeElement as HTMLElement;
}

describe('SpanTree', () => {
  it('renders every span as a treeitem with level, expanded and status text', () => {
    render(<SpanTree trace={trace} selectedId={null} onSelect={() => {}} />);
    expect(screen.getByRole('tree', { name: 'Run spans' })).toBeTruthy();
    expect(items()).toHaveLength(9);
    const [run, node, attempt] = items();
    expect(run!.getAttribute('aria-level')).toBe('1');
    expect(node!.getAttribute('aria-level')).toBe('2');
    expect(attempt!.getAttribute('aria-expanded')).toBe('true');
    const failed = items().find((item) => item.textContent?.includes('attempt 1'))!;
    expect(failed.textContent).toContain('Failed');
    expect(items().filter((item) => item.tabIndex === 0)).toHaveLength(1);
  });

  it('moves with arrows, Home and End, and selects with Enter', () => {
    const onSelect = vi.fn();
    render(<SpanTree trace={trace} selectedId={null} onSelect={onSelect} />);
    const first = items()[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(focused()).toBe(items()[1]);
    expect(focused().tabIndex).toBe(0);
    fireEvent.keyDown(focused(), { key: 'End' });
    expect(focused()).toBe(items()[8]);
    fireEvent.keyDown(focused(), { key: 'ArrowUp' });
    expect(focused()).toBe(items()[7]);
    fireEvent.keyDown(focused(), { key: 'Home' });
    expect(focused()).toBe(items()[0]);
    fireEvent.keyDown(focused(), { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('run');
  });

  it('collapses with ArrowLeft, moves to the parent, and expands / enters with ArrowRight', () => {
    render(<SpanTree trace={trace} selectedId={null} onSelect={() => {}} />);
    const node = items()[1]!;
    node.focus();
    fireEvent.keyDown(node, { key: 'ArrowLeft' });
    expect(node.getAttribute('aria-expanded')).toBe('false');
    expect(items()).toHaveLength(2);
    fireEvent.keyDown(node, { key: 'ArrowLeft' });
    expect(focused()).toBe(items()[0]);
    fireEvent.keyDown(focused(), { key: 'ArrowDown' });
    fireEvent.keyDown(focused(), { key: 'ArrowRight' });
    expect(items()).toHaveLength(9);
    fireEvent.keyDown(focused(), { key: 'ArrowRight' });
    expect(focused()).toBe(items()[2]);
  });

  it('marks the selected span and selects on click', () => {
    const onSelect = vi.fn();
    render(<SpanTree trace={trace} selectedId="node:agent" onSelect={onSelect} />);
    expect(items()[1]!.getAttribute('aria-selected')).toBe('true');
    expect(items()[1]!.tabIndex).toBe(0);
    fireEvent.click(items()[5]!);
    expect(onSelect).toHaveBeenCalledWith('node:agent/a1/c1');
  });

  it('has no axe violations in either theme', async () => {
    const { container } = render(<SpanTree trace={trace} selectedId="run" onSelect={() => {}} />);
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
