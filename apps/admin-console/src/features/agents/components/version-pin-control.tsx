'use client';

/**
 * TASK-947 — the "follow the template's own approved version, or pin one" radio pair, extracted
 * out of `InstructionBindingForm` (TASK-890 §3.6) so `FragmentListEditor` can offer the SAME
 * per-fragment version pin without a second, drifting implementation. Markup and ids are
 * unchanged from the original single-template rendering, so `instruction-binding-form.task890
 * .test.tsx` keeps passing untouched.
 */
import { useState } from 'react';
import { Badge, Input, Label, RadioGroup, RadioGroupItem } from '@arcaai/ui';

/**
 * TASK-1080 C1 #37 — a version number typed as TEXT. `Number(value) || 1` snapped an emptied field
 * straight back to 1, so "12" could not be typed over "4" without first passing through a pin the
 * author never chose. The text is kept as typed; only a positive integer is committed, and an
 * invalid entry says so (and keeps the last valid pin).
 */
export function PinNumberInput({ id, value, onChange, disabled, label = 'Pinned version number' }: { id: string; value: number; onChange: (value: number) => void; disabled?: boolean; label?: string }) {
  const [text, setText] = useState(String(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    // The pin moved from outside (a reload, the other radio): show it.
    setSeen(value);
    setText(String(value));
  }
  const valid = /^[1-9]\d*$/.test(text.trim());
  return (
    <span className="flex flex-col gap-0.5">
      <Input
        id={id}
        inputMode="numeric"
        className="w-20"
        aria-label={label}
        aria-invalid={valid ? undefined : true}
        aria-describedby={valid ? undefined : `${id}-error`}
        value={text}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          if (/^[1-9]\d*$/.test(next.trim())) {
            const number = Number(next.trim());
            setSeen(number);
            onChange(number);
          }
        }}
      />
      {valid ? null : (
        <span id={`${id}-error`} className="text-destructive text-xs">
          Enter a version number (1 or more).
        </span>
      )}
    </span>
  );
}

export interface VersionPinControlProps {
  idPrefix: string;
  approvedVersionNumber?: number | null;
  currentVersionNumber: number;
  /** `null` ⇒ follow the template's own approved version. */
  value: number | null;
  onChange: (value: number | null) => void;
  disabled?: boolean;
  legend?: string;
  /**
   * TASK-1036 W3 — a library prompt is always pinned in an agent: the author may change the pinned
   * version but never clear it, so "follow approved" is not offered. A stored `null` (an agent
   * authored before the rule) renders as the approved version it resolves to today.
   */
  required?: boolean;
}

export function VersionPinControl({
  idPrefix,
  approvedVersionNumber,
  currentVersionNumber,
  value,
  onChange,
  disabled,
  legend = 'Version',
  required = false,
}: VersionPinControlProps) {
  if (required) {
    const pinned = value ?? approvedVersionNumber ?? currentVersionNumber;
    return (
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{legend}</legend>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="font-mono text-xs">
            Pinned to v{pinned}
          </Badge>
          <Label htmlFor={`${idPrefix}-pin-number`} className="text-muted-foreground text-xs font-normal">
            Change version
          </Label>
          <PinNumberInput id={`${idPrefix}-pin-number`} value={pinned ?? 1} disabled={disabled} onChange={onChange} />
        </div>
      </fieldset>
    );
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{legend}</legend>
      <RadioGroup
        value={value === null ? 'approved' : 'pinned'}
        onValueChange={(mode) => onChange(mode === 'approved' ? null : (approvedVersionNumber ?? currentVersionNumber))}
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem id={`${idPrefix}-follow`} value="approved" disabled={disabled} />
          <Label htmlFor={`${idPrefix}-follow`}>Follow approved{approvedVersionNumber != null ? ` (v${approvedVersionNumber})` : ''}</Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem id={`${idPrefix}-pin`} value="pinned" disabled={disabled} />
          <Label htmlFor={`${idPrefix}-pin`}>Pin a version</Label>
          {value !== null ? (
            <PinNumberInput id={`${idPrefix}-pin-number`} value={value} disabled={disabled} onChange={onChange} />
          ) : null}
        </div>
      </RadioGroup>
    </fieldset>
  );
}
