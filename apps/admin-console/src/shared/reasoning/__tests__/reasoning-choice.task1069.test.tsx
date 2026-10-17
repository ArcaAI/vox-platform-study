/**
 * TASK-1069 P-1 (owner decision 2026-10-17) — the tenant admin picks an agent's reasoning as ONE
 * choice: Off · Low · Medium · High, default Off. Stored as the existing posture
 * `parameters.generation.reasoning = { enabled, effort? }`, so nothing downstream changes shape.
 */
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ReasoningChoiceField, reasoningChoiceOf, reasoningFromChoice } from '../reasoning-choice';

describe('reasoningChoiceOf — the stored posture as the one choice the editor shows', () => {
  it('absent and enabled:false are both Off (the platform default is off)', () => {
    expect(reasoningChoiceOf(undefined)).toBe('off');
    expect(reasoningChoiceOf({ enabled: false })).toBe('off');
    expect(reasoningChoiceOf({ enabled: false, effort: 'high' })).toBe('off');
  });

  it('an enabled posture reads as its effort', () => {
    expect(reasoningChoiceOf({ enabled: true, effort: 'low' })).toBe('low');
    expect(reasoningChoiceOf({ enabled: true, effort: 'medium' })).toBe('medium');
    expect(reasoningChoiceOf({ enabled: true, effort: 'high' })).toBe('high');
  });

  it('a stored value outside the four choices is shown as itself, never silently re-mapped', () => {
    expect(reasoningChoiceOf({ enabled: true })).toBe('legacy-on');
    expect(reasoningChoiceOf({ enabled: true, effort: 'minimal' })).toBe('legacy-minimal');
  });
});

describe('reasoningFromChoice — the choice as the posture the gateway already reads', () => {
  it('Off is an explicit enabled:false, never an absent key', () => {
    expect(reasoningFromChoice('off')).toEqual({ enabled: false });
  });

  it('Low / Medium / High turn reasoning on at that effort', () => {
    expect(reasoningFromChoice('low')).toEqual({ enabled: true, effort: 'low' });
    expect(reasoningFromChoice('medium')).toEqual({ enabled: true, effort: 'medium' });
    expect(reasoningFromChoice('high')).toEqual({ enabled: true, effort: 'high' });
  });
});

function Host({ initial, onChange }: { initial?: unknown; onChange: (next: unknown) => void }) {
  const [value, setValue] = useState<unknown>(initial);
  return (
    <ReasoningChoiceField
      id="r"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

describe('ReasoningChoiceField', () => {
  it('is one select labelled Reasoning, Off by default, with the latency cost stated', () => {
    render(<ReasoningChoiceField id="r" value={undefined} onChange={() => undefined} />);
    const trigger = screen.getByLabelText('Reasoning');
    expect(trigger.textContent).toContain('Off');
    expect(screen.getByText(/adds latency/)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('offers exactly Off, Low, Medium and High', () => {
    render(<ReasoningChoiceField id="r" value={undefined} onChange={() => undefined} />);
    fireEvent.keyDown(screen.getByLabelText('Reasoning'), { key: 'ArrowDown' });
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Off', 'Low', 'Medium', 'High']);
  });

  it('choosing High writes enabled:true + effort high; choosing Off writes enabled:false', () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    fireEvent.keyDown(screen.getByLabelText('Reasoning'), { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('option', { name: 'High' }));
    expect(onChange).toHaveBeenLastCalledWith({ enabled: true, effort: 'high' });
    fireEvent.keyDown(screen.getByLabelText('Reasoning'), { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('option', { name: 'Off' }));
    expect(onChange).toHaveBeenLastCalledWith({ enabled: false });
  });

  it('a legacy stored value is shown as the current value and can be replaced', () => {
    render(<ReasoningChoiceField id="r" value={{ enabled: true, effort: 'minimal' }} onChange={() => undefined} />);
    expect(screen.getByLabelText('Reasoning').textContent).toContain('Minimal');
  });

  it('can be disabled', () => {
    render(<ReasoningChoiceField id="r" value={undefined} onChange={() => undefined} disabled />);
    expect((screen.getByLabelText('Reasoning') as HTMLButtonElement).disabled).toBe(true);
  });

  it('has no axe violations', async () => {
    const { container } = render(<ReasoningChoiceField id="r" value={{ enabled: true, effort: 'medium' }} onChange={() => undefined} />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
