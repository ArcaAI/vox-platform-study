import type { ReactNode } from 'react';
import { cn } from '@arcaai/ui';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';

export interface ChoiceOptionProps {
  id: string;
  value: string;
  /** The accessible name: the radio's label. */
  label: ReactNode;
  disabled?: boolean;
  /** Meta under the label (reason, numbers). */
  children?: ReactNode;
  aside?: ReactNode;
  testId?: string;
}

/** TASK-1178 lane C2 — one bordered radio option: label + meta + a right-hand badge. */
export function ChoiceOption({ id, value, label, disabled, children, aside, testId }: ChoiceOptionProps) {
  return (
    <div
      data-testid={testId}
      className={cn(
        'has-[[data-state=checked]]:border-foreground/40 has-[[data-state=checked]]:bg-muted/40 flex items-start gap-3 rounded-md border p-3',
        disabled && 'bg-muted/20',
      )}
    >
      <RadioGroupItem id={id} value={value} disabled={disabled} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Label htmlFor={id} className={cn('flex flex-wrap items-center gap-x-2 font-medium', disabled && 'text-muted-foreground')}>
          {label}
        </Label>
        {children ? <div className="text-muted-foreground flex flex-col gap-1 text-sm">{children}</div> : null}
      </div>
      {aside ? <div className="shrink-0">{aside}</div> : null}
    </div>
  );
}
