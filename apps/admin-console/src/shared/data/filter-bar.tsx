'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconAdjustmentsHorizontal, IconSearch } from '@tabler/icons-react';
import { useIsMobile } from '@arcaai/ui/hooks/use-mobile';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@arcaai/ui/components/shadcn/sheet';
import { formatNumber } from '@/shared/format';

/**
 * Filter bar (frame 08): search + selects left, "Showing x of y" right.
 * Screens own the filter state (nuqs URL-sync); these are controlled inputs.
 *
 * `collapsible` is for a bar pinned in `ScreenTemplate`'s `toolbar` slot: below
 * 768px the filters would take the height the content needs, so they move into
 * a bottom sheet behind one button, the same pattern as the data grid toolbar.
 * It keys on the viewport, not the container, because the limit is viewport
 * height and the bar must stay inline beside a desktop sidebar.
 */
export function FilterBar({
  children,
  shown,
  total,
  collapsible = false,
  activeCount = 0,
}: {
  children: ReactNode;
  shown?: number;
  total?: number;
  collapsible?: boolean;
  /** How many filters are set, shown on the collapsed button. */
  activeCount?: number;
}) {
  const isNarrow = useIsMobile();
  return (
    <div className="bg-card flex flex-wrap items-center gap-3 rounded-md border p-2">
      {collapsible && isNarrow ? (
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="outline" size="sm">
              <IconAdjustmentsHorizontal aria-hidden />
              Filters
              {activeCount > 0 ? (
                <Badge variant="secondary" className="ml-0.5 rounded-sm px-1 font-normal">
                  {formatNumber(activeCount)}
                </Badge>
              ) : null}
            </Button>
          </SheetTrigger>
          <SheetContent side="bottom" className="max-h-[85svh] overflow-y-auto">
            <SheetHeader>
              <SheetTitle>Filters</SheetTitle>
            </SheetHeader>
            <div className="flex flex-col items-start gap-3 p-4 pt-0">{children}</div>
          </SheetContent>
        </Sheet>
      ) : (
        children
      )}
      {shown !== undefined && total !== undefined ? (
        <span aria-live="polite" className="text-muted-foreground ml-auto pr-2 text-sm">
          Showing {formatNumber(shown)} of {formatNumber(total)}
        </span>
      ) : null}
    </div>
  );
}

/** Debounced (300ms per frame 08) controlled search input with a visible label for AT. */
export function FilterSearch({
  label,
  placeholder,
  value,
  onChange,
  debounceMs = 300,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  debounceMs?: number;
}) {
  const [draft, setDraft] = useState(value);
  const [lastValue, setLastValue] = useState(value);

  // Re-sync when the URL state changes externally (back/forward, clear
  // all) — the render-time derived-state reset pattern, not an effect.
  if (value !== lastValue) {
    setLastValue(value);
    setDraft(value);
  }

  useEffect(() => {
    if (draft === value) return;
    const timer = setTimeout(() => onChange(draft), debounceMs);
    return () => clearTimeout(timer);
  }, [draft, value, onChange, debounceMs]);

  // Closing a collapsed bar's sheet unmounts this input, which clears the timer
  // above: apply what was typed rather than dropping it.
  const latest = useRef({ draft, value, onChange });
  useEffect(() => {
    latest.current = { draft, value, onChange };
  });
  useEffect(
    () => () => {
      const pending = latest.current;
      if (pending.draft !== pending.value) pending.onChange(pending.draft);
    },
    [],
  );

  return (
    <div className="relative w-64 max-w-full">
      <IconSearch aria-hidden className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
      <Input aria-label={label} placeholder={placeholder} value={draft} onChange={(event) => setDraft(event.target.value)} className="h-9 pl-8" />
    </div>
  );
}

export interface FilterOption {
  value: string;
  label: string;
}

/**
 * Labelled select filter ("Status: All"). `value=''` represents "All" —
 * Radix Select reserves the empty string, so a sentinel maps in and out.
 */
const ALL_SENTINEL = '__all__';

export function FilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel = 'All',
  id,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: FilterOption[];
  allLabel?: string;
  id: string;
}) {
  // `htmlFor` alone does not name this control. The trigger is a <button> with
  // role="combobox", and a native <label for> is not honoured on a button by
  // browsers' accessible-name computation — the name falls through to the
  // button's CONTENT, which is the selected value. Every unset filter therefore
  // announced as "All, combobox", so two filters on one screen were
  // indistinguishable and neither said what it filtered. aria-labelledby is what
  // actually binds the visible label, and pointing it at that same element keeps
  // the two from drifting apart.
  const labelId = `${id}-label`;
  return (
    <div className="flex items-center gap-1.5">
      <Label id={labelId} htmlFor={id} className="text-muted-foreground text-sm font-normal">
        {label}:
      </Label>
      <Select value={value === '' ? ALL_SENTINEL : value} onValueChange={(next) => onChange(next === ALL_SENTINEL ? '' : next)}>
        <SelectTrigger id={id} aria-labelledby={labelId} size="sm" className="min-w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_SENTINEL}>{allLabel}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
