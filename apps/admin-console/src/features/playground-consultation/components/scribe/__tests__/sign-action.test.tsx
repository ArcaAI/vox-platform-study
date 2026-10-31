/**
 * TASK-1109 board 50.1 — the ONE sign control, in the frame's action slot. Moved from the case-note
 * column (TASK-1050 W3b intent kept): warnings are acknowledged in one confirm step, an inbound hold
 * is resolved and signed in one action, the safety flag needs an override, and a hold disables
 * signing with a visible reason.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import { GUARDRAIL_NOTICE_DEFAULT_MESSAGES, type GuardrailNotice } from '@arcaai/types';
import { SignAction } from '../sign-action';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

afterEach(cleanup);

const warning: GuardrailNotice = {
  schemaVersion: 1,
  noticeId: 'w-1',
  type: 'guardrail.warning',
  direction: 'outbound',
  action: 'warn',
  checks: [{ checkId: 'clinical_safety_judge', category: 'dangerous_dosing', severity: 'high' }],
  itemIds: ['note-1'],
  messageKey: 'guardrail.warning.generic',
  defaultMessage: GUARDRAIL_NOTICE_DEFAULT_MESSAGES['guardrail.warning.generic'],
  requiresAcknowledgement: true,
  resumable: false,
  policyVersion: 'pv',
  occurredAt: '2026-10-07T09:15:00.000Z',
};

function props(overrides: Partial<React.ComponentProps<typeof SignAction>> = {}): React.ComponentProps<typeof SignAction> {
  return { hasNote: true, isEditing: false, safetyFlag: false, onApprove: vi.fn(), approvePending: false, approved: false, ...overrides };
}

describe('SignAction', () => {
  it('signs directly when there is nothing outstanding', () => {
    const onApprove = vi.fn();
    render(<SignAction {...props({ onApprove })} />);
    fireEvent.click(screen.getByRole('button', { name: /sign & save/i }));
    expect(onApprove).toHaveBeenCalledWith({ overrideSafetyFlag: false });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('counts the open items as "Resolve & sign (n)" and acknowledges warnings in one confirm step', () => {
    const onApprove = vi.fn();
    render(<SignAction {...props({ onApprove, approveWarnings: [warning, { ...warning, noticeId: 'w-2' }] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resolve & sign (2)' }));
    expect(onApprove).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /acknowledge and sign/i }));
    expect(onApprove).toHaveBeenCalledWith({ overrideSafetyFlag: false, acknowledgeGuardrailNotices: true });
  });

  it('an INBOUND hold is resolved and signed in one action', () => {
    const onApprove = vi.fn();
    const hold: GuardrailNotice = {
      ...warning,
      noticeId: 'b-1',
      type: 'guardrail.blocked',
      action: 'block',
      direction: 'inbound',
      checks: [{ checkId: 'injection_judge', category: 'instruction_override', severity: 'high' }],
      messageKey: 'guardrail.blocked.inbound',
      defaultMessage: GUARDRAIL_NOTICE_DEFAULT_MESSAGES['guardrail.blocked.inbound'],
      requiresAcknowledgement: false,
      resumable: true,
    };
    render(<SignAction {...props({ onApprove, approveHold: { notice: hold, resolutions: ['item_excluded', 'acknowledged'] } })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resolve & sign (1)' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /exclude the flagged content, resolve & sign/i }));
    expect(onApprove).toHaveBeenCalledWith({
      overrideSafetyFlag: false,
      acknowledgeGuardrailNotices: true,
      resolveHold: { noticeId: 'b-1', resolution: 'item_excluded' },
    });
  });

  it('blocks signing behind the safety override, then allows it', () => {
    const onApprove = vi.fn();
    render(<SignAction {...props({ onApprove, safetyFlag: true })} />);
    const sign = screen.getByRole('button', { name: /sign & save/i }) as HTMLButtonElement;
    expect(sign.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/override safety flag/i));
    expect(sign.disabled).toBe(false);
    fireEvent.click(sign);
    expect(onApprove).toHaveBeenCalledWith({ overrideSafetyFlag: true });
  });

  it('disables signing during a hold with a visible reason', () => {
    render(<SignAction {...props({ approveDisabledReason: 'Resolve the guardrail hold before signing.' })} />);
    expect((screen.getByRole('button', { name: /sign & save/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Resolve the guardrail hold before signing.')).toBeDefined();
  });

  it('is disabled without a note and while editing, and reads "Signed" once approved', () => {
    const { rerender } = render(<SignAction {...props({ hasNote: false })} />);
    expect((screen.getByRole('button', { name: /sign & save/i }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<SignAction {...props({ isEditing: true })} />);
    expect((screen.getByRole('button', { name: /sign & save/i }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<SignAction {...props({ approved: true })} />);
    expect((screen.getByRole('button', { name: 'Signed' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
