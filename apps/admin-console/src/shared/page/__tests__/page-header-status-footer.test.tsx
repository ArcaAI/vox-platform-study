import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PageHeader } from '../page-header';
import { StatusFooter } from '../status-footer';

describe('PageHeader actions slot', () => {
  it('wraps inside the slot and never exceeds it', () => {
    render(<PageHeader title="T" actions={<button>A</button>} />);
    const slot = screen.getByRole('button', { name: 'A' }).parentElement!;
    for (const c of ['min-w-0', 'max-w-full', 'flex-wrap']) expect(slot.classList.contains(c)).toBe(true);
    expect(slot.classList.contains('shrink-0')).toBe(false);
  });
});

describe('StatusFooter', () => {
  it('is hidden below md when only `end` is given', () => {
    const { container } = render(<StatusFooter end="meta" />);
    const footer = container.querySelector('footer')!;
    expect(footer.classList.contains('hidden')).toBe(true);
    expect(footer.classList.contains('md:flex')).toBe(true);
  });
  it('stays visible at every width when `start` is given', () => {
    const { container } = render(<StatusFooter start="status" end="meta" />);
    const footer = container.querySelector('footer')!;
    expect(footer.classList.contains('hidden')).toBe(false);
    expect(footer.classList.contains('flex')).toBe(true);
  });
});
