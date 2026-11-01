/**
 * TASK-1114 review PHI-2 — the Input / Output tab masks OUTPUTS by default exactly like inputs
 * (text → masked placeholder, objects → masked JSON), with one Reveal / Hide control for the tab.
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { foldRunTrace } from '../lib/run-trace';
import type { TraceEnvelope } from '../lib/types';
import { RUN_START_EPOCH } from '../lib/__tests__/fixtures';
import { SpanIo } from '../span-detail/span-io';

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('dark');
});

const at = (ms: number) => new Date(RUN_START_EPOCH + ms).toISOString();
const ev = (seq: number, type: string, data: unknown, nodeId?: string): TraceEnvelope => ({ seq, runId: 'run_io', type, ts: at(seq * 10), ...(nodeId ? { nodeId } : {}), data });

const trace = foldRunTrace([
  ev(1, 'run.started', { kind: 'workflow', slug: 'io', versionNumber: 1 }),
  ev(2, 'node.started', { kind: 'llm', label: 'Summarise', attempt: 1 }, 'n1'),
  ev(3, 'data.bound', { inputs: [{ input: 'message', source: { kind: 'from', path: 'input.text' }, value: 'INPUT SECRET', phiClass: 'PHI' }] }, 'n1'),
  ev(4, 'output.text.delta', { field: 'text', text: 'TEXT SECRET' }, 'n1'),
  ev(5, 'output.data', { field: 'summary', value: { label: 'HIV', patient: { name: 'Ada' } } }, 'n1'),
  ev(6, 'node.completed', { status: 'COMPLETED', durationMs: 50 }, 'n1'),
  ev(7, 'run.completed', { status: 'COMPLETED', durationMs: 70, tokens: { in: 0, out: 0 } }),
]);

describe('SpanIo', () => {
  it('masks inputs and outputs until the one Reveal, then hides them again', () => {
    renderWithProviders(<SpanIo trace={trace} span={trace.spans['node:n1']!} />);
    const text = () => document.body.textContent ?? '';
    expect(text()).not.toMatch(/INPUT SECRET|TEXT SECRET|HIV|Ada/);
    expect(screen.getByText('••• masked (11 chars)')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Reveal' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(text()).toContain('INPUT SECRET');
    expect(text()).toContain('TEXT SECRET');
    expect(text()).toContain('HIV');
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(text()).not.toMatch(/INPUT SECRET|TEXT SECRET|HIV|Ada/);
  });

  it('has no axe violations in either theme', async () => {
    const { container } = renderWithProviders(<SpanIo trace={trace} span={trace.spans['node:n1']!} />);
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
