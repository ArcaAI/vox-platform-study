/** TASK-1080 F34 — plain-language OCC alert; the "edits kept" claim is opt-in. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayError } from '@/shared/api';
import { OccConflictAlert } from '../occ-alert';

afterEach(() => cleanup());

const conflict = () => new GatewayError(412, 'Precondition Failed');
const missing = () => new GatewayError(428, 'Precondition Required');

describe('OccConflictAlert', () => {
  it('uses a plain-language title with no raw HTTP status', () => {
    render(<OccConflictAlert error={conflict()} onReload={vi.fn()} />);
    expect(screen.getByText(/changed by someone else/i)).toBeTruthy();
    expect(screen.queryByText(/412|precondition/i)).toBeNull();
  });

  it('does not claim edits were kept unless the caller says so', () => {
    const { rerender } = render(<OccConflictAlert error={conflict()} onReload={vi.fn()} />);
    expect(screen.queryByText(/edits are kept/i)).toBeNull();
    rerender(<OccConflictAlert error={conflict()} onReload={vi.fn()} editsKept />);
    expect(screen.getByText(/your unsaved edits are kept/i)).toBeTruthy();
  });

  it('offers reload and optional overwrite', () => {
    const onReload = vi.fn();
    const onOverwrite = vi.fn();
    render(<OccConflictAlert error={conflict()} onReload={onReload} onOverwrite={onOverwrite} />);
    fireEvent.click(screen.getByRole('button', { name: /reload latest/i }));
    fireEvent.click(screen.getByRole('button', { name: /overwrite anyway/i }));
    expect(onReload).toHaveBeenCalledOnce();
    expect(onOverwrite).toHaveBeenCalledOnce();
  });

  it('explains a missing precondition without HTTP jargon', () => {
    render(<OccConflictAlert error={missing()} onReload={vi.fn()} />);
    expect(screen.getByText(/page is out of date/i)).toBeTruthy();
    expect(screen.queryByText(/428|if-match|precondition/i)).toBeNull();
  });

  it('renders nothing for other errors', () => {
    const { container } = render(<OccConflictAlert error={new GatewayError(500, 'boom')} onReload={vi.fn()} />);
    expect(container.textContent).toBe('');
  });
});
