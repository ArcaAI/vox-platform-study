import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilterBar, FilterSearch } from '../filter-bar';

function mockViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('FilterBar', () => {
  it('collapses a collapsible bar below 768 and opens the filters in a sheet', async () => {
    mockViewport(320);
    render(
      <FilterBar collapsible activeCount={2} shown={3} total={9}>
        <input aria-label="Status" />
      </FilterBar>,
    );

    const trigger = await screen.findByRole('button', { name: /Filters/ });
    expect(screen.queryByRole('textbox', { name: 'Status' })).toBeNull();
    expect(trigger.textContent).toContain('2');
    expect(screen.getByText('Showing 3 of 9')).toBeTruthy();

    fireEvent.click(trigger);
    expect(await screen.findByRole('dialog', { name: 'Filters' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Status' })).toBeTruthy();
  });

  it('shows no count when no filter is active', async () => {
    mockViewport(320);
    render(
      <FilterBar collapsible activeCount={0}>
        <input aria-label="Status" />
      </FilterBar>,
    );

    expect((await screen.findByRole('button', { name: 'Filters' })).textContent).toBe('Filters');
  });

  it('keeps a collapsible bar inline at 768', () => {
    mockViewport(768);
    render(
      <FilterBar collapsible activeCount={2}>
        <input aria-label="Status" />
      </FilterBar>,
    );

    expect(screen.getByRole('textbox', { name: 'Status' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Filters/ })).toBeNull();
  });

  it('keeps a bar that is not collapsible inline below 768', () => {
    mockViewport(320);
    render(
      <FilterBar>
        <input aria-label="Status" />
      </FilterBar>,
    );

    expect(screen.getByRole('textbox', { name: 'Status' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Filters/ })).toBeNull();
  });
});

describe('FilterSearch', () => {
  it('applies a pending draft when it unmounts inside the debounce', () => {
    const onChange = vi.fn();
    const { unmount } = render(<FilterSearch label="Search" placeholder="Search" value="" onChange={onChange} debounceMs={10_000} />);

    fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: 'abc' } });
    expect(onChange).not.toHaveBeenCalled();

    unmount();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('abc');
  });

  it('does not call onChange on unmount when nothing is pending', () => {
    const onChange = vi.fn();
    const { unmount } = render(<FilterSearch label="Search" placeholder="Search" value="abc" onChange={onChange} />);

    unmount();
    expect(onChange).not.toHaveBeenCalled();
  });
});
