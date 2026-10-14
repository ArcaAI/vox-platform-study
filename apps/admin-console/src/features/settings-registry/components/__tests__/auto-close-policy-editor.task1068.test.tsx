/**
 * TASK-1068 — the dedicated `consultation.autoClose` editor. An admin sets hours of inactivity
 * (stored as minutes) or a time of day (shown with the tenant's consultation-day time zone) instead
 * of hand-editing `{ mode, idleMinutes, dailyAt }` JSON. The value still goes through the registry
 * drawer's load / If-Match / save path; only the control differs.
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { AutoClosePolicyEditor } from '../auto-close-policy-editor';
import { autoClosePolicyProblem } from '../auto-close-policy';

const timeZoneRead = vi.hoisted(() => ({ data: { data: { value: 'Asia/Kolkata' } } as unknown, isLoading: false }));
vi.mock('../../api/hooks', () => ({
  useRegistrySetting: vi.fn((key: string) => (key === 'consultation.appointmentDay.timeZone' ? timeZoneRead : { data: undefined, isLoading: false })),
}));

afterEach(cleanup);

function Harness({ initial, onDraft }: { initial: string; onDraft: (draft: string) => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <AutoClosePolicyEditor
      id="ac"
      draft={draft}
      scope="tenant"
      onChange={(next) => {
        setDraft(next);
        onDraft(next);
      }}
    />
  );
}

const lastPolicy = (spy: ReturnType<typeof vi.fn>) => JSON.parse(spy.mock.calls.at(-1)?.[0] as string);

describe('AutoClosePolicyEditor', () => {
  it('shows idle mode in hours and writes minutes back', () => {
    const onDraft = vi.fn();
    renderWithProviders(<Harness initial={JSON.stringify({ mode: 'idle', idleMinutes: 720, dailyAt: null })} onDraft={onDraft} />);

    const hours = screen.getByLabelText(/hours of inactivity/i) as HTMLInputElement;
    expect(hours.value).toBe('12');

    fireEvent.change(hours, { target: { value: '1.5' } });
    expect(lastPolicy(onDraft)).toEqual({ mode: 'idle', idleMinutes: 90, dailyAt: null });
    expect((screen.getByLabelText(/hours of inactivity/i) as HTMLInputElement).value).toBe('1.5');
  });

  it('refuses hours outside 0.25 to 168 with a message under the field', () => {
    const onDraft = vi.fn();
    renderWithProviders(<Harness initial={JSON.stringify({ mode: 'idle', idleMinutes: 720, dailyAt: null })} onDraft={onDraft} />);

    fireEvent.change(screen.getByLabelText(/hours of inactivity/i), { target: { value: '200' } });

    expect(screen.getByRole('alert').textContent).toMatch(/0\.25 to 168 hours/);
    expect(screen.getByLabelText(/hours of inactivity/i).getAttribute('aria-invalid')).toBe('true');
    expect(autoClosePolicyProblem(lastPolicy(onDraft))).toMatch(/0\.25 to 168 hours/);
  });

  it('switches to a daily time of day and shows the tenant time zone', () => {
    const onDraft = vi.fn();
    renderWithProviders(<Harness initial={JSON.stringify({ mode: 'idle', idleMinutes: 720, dailyAt: null })} onDraft={onDraft} />);

    fireEvent.click(screen.getByRole('radio', { name: /at a time of day/i }));
    expect(screen.getByText(/Asia\/Kolkata/)).toBeTruthy();
    // A time is required in daily mode.
    expect(autoClosePolicyProblem(lastPolicy(onDraft))).toMatch(/time of day/i);

    fireEvent.change(screen.getByLabelText(/close at/i), { target: { value: '18:30' } });
    // idleMinutes is kept: the harness clinician-gate wait is derived from it.
    expect(lastPolicy(onDraft)).toEqual({ mode: 'daily', idleMinutes: 720, dailyAt: '18:30' });
    expect(autoClosePolicyProblem(lastPolicy(onDraft))).toBeUndefined();
  });

  it('an unreadable stored value starts from the platform default rather than an empty form', () => {
    renderWithProviders(<Harness initial="" onDraft={vi.fn()} />);
    expect((screen.getByLabelText(/hours of inactivity/i) as HTMLInputElement).value).toBe('12');
  });

  it('has no axe violations', async () => {
    const { container } = renderWithProviders(
      <Harness initial={JSON.stringify({ mode: 'daily', idleMinutes: 720, dailyAt: '23:00' })} onDraft={vi.fn()} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('autoClosePolicyProblem', () => {
  it('accepts the descriptor shapes and refuses the rest', () => {
    expect(autoClosePolicyProblem({ mode: 'idle', idleMinutes: 15, dailyAt: null })).toBeUndefined();
    expect(autoClosePolicyProblem({ mode: 'idle', idleMinutes: 10_080, dailyAt: null })).toBeUndefined();
    expect(autoClosePolicyProblem({ mode: 'idle', idleMinutes: 14, dailyAt: null })).toBeDefined();
    expect(autoClosePolicyProblem({ mode: 'daily', idleMinutes: 720, dailyAt: '24:00' })).toBeDefined();
    expect(autoClosePolicyProblem('nope')).toBeDefined();
  });
});
