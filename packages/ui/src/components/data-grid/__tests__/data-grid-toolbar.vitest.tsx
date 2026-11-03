import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DataGridToolbar } from '../data-grid-toolbar';
import type { ColumnDef } from '../table-features';
import { useDataGrid } from '../use-data-grid';

interface Row {
  id: string;
  name: string;
  status: string;
}

const FILTERABLE: ColumnDef<Row>[] = [
  { accessorKey: 'name', meta: { label: 'Name' } },
  { accessorKey: 'status', meta: { label: 'Status', variant: 'multiSelect', options: [{ label: 'Active', value: 'ACTIVE' }] } },
];
const PLAIN: ColumnDef<Row>[] = [{ accessorKey: 'name', meta: { label: 'Name' } }];

let width = 500;

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.getBoundingClientRect = function () {
    return { width, height: 40, top: 0, left: 0, right: width, bottom: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
});

afterEach(() => {
  width = 500;
});

function renderToolbar(columns: ColumnDef<Row>[], features: Record<string, boolean>) {
  const { result } = renderHook(() =>
    useDataGrid<Row>({ data: [{ id: '1', name: 'A', status: 'ACTIVE' }], columns, getRowId: (r) => r.id, features }),
  );
  return render(<DataGridToolbar grid={result.current} />);
}

describe('DataGridToolbar below 768 (sheet mode)', () => {
  it('renders a "View" sheet trigger when there are no filterable columns, reaching density and columns', async () => {
    renderToolbar(PLAIN, { facetedFilters: false, columnVisibility: true });
    const trigger = screen.getByRole('button', { name: /^View$/ });
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(screen.getByText('Filters & view')).toBeTruthy();
    expect(screen.getByText('Density')).toBeTruthy();
    expect(screen.getByText('Columns')).toBeTruthy();
    expect(screen.queryByText('Status')).toBeNull();
    expect(document.querySelector('[data-slot="separator"]')).toBeNull();
  });

  it('keeps the "Filters" label when filterable columns exist', () => {
    renderToolbar(FILTERABLE, { facetedFilters: true, columnVisibility: true });
    expect(screen.getByRole('button', { name: /Filters/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^View$/ })).toBeNull();
  });

  it('still renders the View trigger with column visibility off, because density has no feature flag', () => {
    renderToolbar(PLAIN, { facetedFilters: false, columnVisibility: false });
    expect(screen.getByRole('button', { name: /^View$/ })).toBeTruthy();
  });
});

describe('DataGridToolbar at 768 and above', () => {
  it('renders no sheet trigger; density is inline', () => {
    width = 900;
    renderToolbar(PLAIN, { facetedFilters: false, columnVisibility: true });
    expect(screen.queryByRole('button', { name: /^View$/ })).toBeNull();
    expect(screen.getByTitle('Toggle density')).toBeTruthy();
  });
});
