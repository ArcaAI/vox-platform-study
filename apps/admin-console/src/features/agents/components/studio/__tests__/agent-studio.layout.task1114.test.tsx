/**
 * TASK-1114 review U-7 (WCAG 1.4.10 Reflow) — below a 64rem container the studio's three panes
 * (configuration / test / inspector) stack vertically in ONE scrolling region instead of three
 * squeezed columns; at a wide container the side-by-side layout stays as it was.
 */
import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { AgentStudioScreen } from '../agent-studio';
import { lineageRows, stubFetch, taskStreamMock, traceStream, useRunTraceStreamMock } from './studio-harness';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/agents/clinic-summarizer/studio' }));
vi.mock('@/shared/streams', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/shared/streams')>()), useTaskStream: (taskId: string | null) => taskStreamMock(taskId) }));
vi.mock('@/shared/sandbox/api/use-run-trace-stream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/sandbox/api/use-run-trace-stream')>()),
  useRunTraceStream: (runId: string | null) => useRunTraceStreamMock(runId),
}));

/** A ResizeObserver whose every observed element reports `width` × 600. */
function observeWidth(width: number) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        const size = [{ inlineSize: width, blockSize: 600 }];
        const entry = { target, contentRect: { width, height: 600 } as DOMRectReadOnly, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size };
        queueMicrotask(() => this.callback([entry as unknown as ResizeObserverEntry], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    },
  );
}

const group = () => document.querySelector('[data-slot="resizable-panel-group"]') as HTMLElement;

beforeEach(() => traceStream.reset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove('dark');
});

describe('Agent Studio — reflow below 64rem (review U-7)', () => {
  it('stacks the panes vertically in one scrolling region on a narrow container', async () => {
    observeWidth(600);
    stubFetch(lineageRows());
    const { container } = renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
    await screen.findByRole('region', { name: 'Configuration' });
    await act(async () => undefined);
    expect(group().style.flexDirection).toBe('column');
    const scroller = document.querySelector('[data-slot="agent-studio-panes"]') as HTMLElement;
    expect(scroller.dataset.layout).toBe('stacked');
    expect(scroller.className).toContain('overflow-y-auto');
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps the side-by-side panes on a wide container', async () => {
    observeWidth(1400);
    stubFetch(lineageRows());
    renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
    await screen.findByRole('region', { name: 'Configuration' });
    await act(async () => undefined);
    expect(group().style.flexDirection).toBe('row');
    expect((document.querySelector('[data-slot="agent-studio-panes"]') as HTMLElement).dataset.layout).toBe('side-by-side');
  });
});
