/**
 * TASK-1109 — the shared playground frame: one width system, one action
 * slot (RunBar or `actions`), the identity chip in the pinned header, and
 * frame-scoped ⌘/Ctrl+Enter / Esc shortcuts.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaygroundFrame } from '../playground-frame';

vi.mock('../playground-identity', () => ({
  PlaygroundIdentity: () => <span>identity-chip</span>,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function run(overrides: Partial<Parameters<typeof PlaygroundFrame>[0]['run'] & object> = {}) {
  return { running: false, onRun: vi.fn(), onStop: vi.fn(), ...overrides };
}

describe('PlaygroundFrame', () => {
  it('renders the h1, description, identity chip and children inside one frame', () => {
    render(
      <PlaygroundFrame title="Live Transcription" description="Streaming session">
        <p>body</p>
      </PlaygroundFrame>,
    );

    const frame = document.querySelector('[data-slot="playground-frame"]') as HTMLElement;
    expect(frame).not.toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Live Transcription' })).toBeDefined();
    expect(screen.getByText('Streaming session')).toBeDefined();
    expect(screen.getByText('identity-chip')).toBeDefined();
    expect(frame.contains(screen.getByText('body'))).toBe(true);
  });

  it('renders Run while idle and Stop while running, with labels and a visible disabled reason', () => {
    const { rerender } = render(<PlaygroundFrame title="T" run={run({ runLabel: 'Start session', disabled: true, disabledReason: 'Pick a tenant first' })}>x</PlaygroundFrame>);

    const start = screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    const reason = screen.getByText('Pick a tenant first');
    expect(start.getAttribute('aria-describedby')).toBe(reason.id);

    rerender(<PlaygroundFrame title="T" run={run({ running: true, stopLabel: 'Stop session', connection: 'live' })}>x</PlaygroundFrame>);
    expect(screen.getByRole('button', { name: 'Stop session' })).toBeDefined();
    expect(screen.getByText('Live')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
  });

  it('puts the h1 and the identity chip on one title row, with the description below (design 00 shell)', () => {
    render(
      <PlaygroundFrame title="LLM Playground" description="Compose a prompt" badges={<span>badge</span>}>
        x
      </PlaygroundFrame>,
    );
    const row = document.querySelector('[data-slot="playground-frame-title-row"]') as HTMLElement;
    expect(row.contains(screen.getByRole('heading', { level: 1 }))).toBe(true);
    expect(row.contains(screen.getByText('identity-chip'))).toBe(true);
    expect(row.contains(screen.getByText('badge'))).toBe(true);
    expect(row.contains(screen.getByText('Compose a prompt'))).toBe(false);
  });

  it('shows the run shortcut on the control without changing its accessible name', () => {
    const { rerender } = render(<PlaygroundFrame title="T" run={run()}>x</PlaygroundFrame>);
    const runButton = screen.getByRole('button', { name: 'Run' });
    expect(runButton.getAttribute('aria-keyshortcuts')).toBe('Meta+Enter Control+Enter');
    expect(runButton.querySelector('[data-slot="kbd"]')?.textContent).toBe('⌘↵');

    rerender(<PlaygroundFrame title="T" run={run({ running: true })}>x</PlaygroundFrame>);
    const stop = screen.getByRole('button', { name: 'Stop' });
    expect(stop.getAttribute('aria-keyshortcuts')).toBe('Escape');
    expect(stop.querySelector('[data-slot="kbd"]')?.textContent).toBe('Esc');
  });

  it('runs on ⌘/Ctrl+Enter and stops on Esc, but not from inside text fields', () => {
    const idle = run();
    const { rerender } = render(
      <PlaygroundFrame title="T" run={idle}>
        <textarea aria-label="prompt" />
        <button type="button">focus me</button>
      </PlaygroundFrame>,
    );

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'prompt' }), { key: 'Enter', metaKey: true });
    expect(idle.onRun).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('button', { name: 'focus me' }), { key: 'Enter', ctrlKey: true });
    expect(idle.onRun).toHaveBeenCalledTimes(1);

    const busy = run({ running: true });
    rerender(
      <PlaygroundFrame title="T" run={busy}>
        <input aria-label="search" />
        <button type="button">focus me</button>
      </PlaygroundFrame>,
    );
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'search' }), { key: 'Escape' });
    expect(busy.onStop).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('button', { name: 'focus me' }), { key: 'Escape' });
    expect(busy.onStop).toHaveBeenCalledTimes(1);
  });

  it('ignores the run shortcut while the run control is disabled', () => {
    const disabled = run({ disabled: true });
    render(
      <PlaygroundFrame title="T" run={disabled}>
        <button type="button">focus me</button>
      </PlaygroundFrame>,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'focus me' }), { key: 'Enter', metaKey: true });
    expect(disabled.onRun).not.toHaveBeenCalled();
  });

  it('renders `actions` in the same slot when the screen has no single run action', () => {
    render(
      <PlaygroundFrame title="T" actions={<button type="button">New profile</button>}>
        x
      </PlaygroundFrame>,
    );
    expect(screen.getByRole('button', { name: 'New profile' })).toBeDefined();
  });

  it("uses the whole content area with the console's own gutters: no width cap, no extra padding", () => {
    render(
      <PlaygroundFrame title="T" toolbar={<span>toolbar</span>}>
        <p>body</p>
      </PlaygroundFrame>,
    );
    const frame = document.querySelector('[data-slot="playground-frame"]') as HTMLElement;
    expect(frame.querySelector('[class*="max-w-"]')).toBeNull();
    expect(frame.querySelector('[class*="px-4"], [class*="px-6"]')).toBeNull();
    // Same heading scale as every other console screen (`PageHeader`).
    expect(screen.getByRole('heading', { level: 1 }).className).toContain('text-2xl');
  });

  it('forwards toolbar, tabs and footer to the screen template', () => {
    render(
      <PlaygroundFrame title="T" toolbar={<span>toolbar</span>} tabs={<span>tabs</span>} footer={<span>footer</span>}>
        x
      </PlaygroundFrame>,
    );
    expect(screen.getByText('toolbar')).toBeDefined();
    expect(screen.getByText('tabs')).toBeDefined();
    expect(screen.getByText('footer')).toBeDefined();
  });
});
