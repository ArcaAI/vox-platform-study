'use client';

/**
 * TASK-1109 board 50.1 — where the visit is: Capture → Transcript → Review note → Sign. Each step
 * states its state in text ("done" / "current"), so meaning never rides on colour alone (rule 11 §11).
 */
import { IconCheck } from '@tabler/icons-react';
import { cn } from '@arcaai/ui';
import { SCRIBE_STEPS, deriveScribeStep } from '../../lib/scribe-step';

export function ScribeStepper({ status, hasNote }: { status: string | null | undefined; hasNote: boolean }) {
  const state = deriveScribeStep(status, hasNote);
  if (!state) return null;
  const currentIndex = SCRIBE_STEPS.findIndex((step) => step.key === state.current);

  return (
    <ol aria-label="Consultation progress" className="flex flex-wrap items-center gap-1 text-xs" data-slot="scribe-stepper">
      {SCRIBE_STEPS.map((step, index) => {
        const done = index < currentIndex || state.complete;
        const current = index === currentIndex && !state.complete;
        return (
          <li
            key={step.key}
            aria-current={current ? 'step' : undefined}
            className={cn(
              'flex items-center gap-1 rounded-full border px-2 py-0.5',
              current ? 'border-primary bg-primary/10 text-foreground font-medium' : done ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {done ? <IconCheck aria-hidden className="size-3" /> : <span aria-hidden className="font-mono">{index + 1}</span>}
            {step.label}
            <span className="sr-only">{done ? ' (done)' : current ? ' (current)' : ''}</span>
          </li>
        );
      })}
    </ol>
  );
}
