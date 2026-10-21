/** TASK-1080 C1 #37 — a pinned version number is typed as text: clearing the field never snaps it to 1. */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { VersionPinControl } from '../version-pin-control';

afterEach(cleanup);

describe('VersionPinControl — pinned number', () => {
  it('lets the author clear the field and type a new number, committing only a valid one', () => {
    const onChange = vi.fn();
    renderWithProviders(<VersionPinControl idPrefix="p" approvedVersionNumber={3} currentVersionNumber={5} value={4} onChange={onChange} />);
    const input = screen.getByLabelText('Pinned version number') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe('');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/enter a version number/i)).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');

    fireEvent.change(input, { target: { value: '12' } });
    expect(onChange).toHaveBeenLastCalledWith(12);
    expect(onChange).not.toHaveBeenCalledWith(1);
  });
});
