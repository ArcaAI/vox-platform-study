'use client';

/**
 * TASK-1114 OD-13 / AC-17 — every test-only override is visibly an override: the fieldset's legend
 * says "This test only", and the note says it is never saved to the agent.
 */
import type { ReactNode } from 'react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';

export function TestOnlyBadge() {
  return (
    <Badge variant="outline" className="font-normal">
      This test only
    </Badge>
  );
}

export function TestOnlyFieldset({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <fieldset className="border-border flex flex-col gap-3 rounded-md border border-dashed p-3">
      <legend className="flex items-center gap-2 px-1 text-sm font-medium">
        <span>{title}</span>
        <TestOnlyBadge />
      </legend>
      <p className="text-muted-foreground text-xs">{note}</p>
      {children}
    </fieldset>
  );
}

/** One label/value fact in a metrics strip. */
export function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );
}

export function Facts({ label, children }: { label: string; children: ReactNode }) {
  return (
    <dl aria-label={label} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {children}
    </dl>
  );
}
