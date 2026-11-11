'use client';

/**
 * TASK-1111 — the coverage warning on the case note.
 *
 * The harness's coverage check either left gaps in the note or did not run (`unchecked`: no fact
 * ledger, or the note was written before the encounter's final transcript). Either way the note can
 * look complete while it is not (BUG-068). Advisory only (OD-4): it names what is missing and leaves
 * signing to the clinician. Announced politely — information, not an emergency.
 *
 * TASK-1177 — a `ledger_disabled` gap means the check was switched OFF for this consultation (its
 * workflow, the tenant or the platform default): said as neutral information, not as the warning.
 */

import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import type { NoteCoverage } from '../../api/note-coverage';

/** TASK-1177 — the harness's gap kind for "the fact ledger is off for this consultation". */
const LEDGER_DISABLED = 'ledger_disabled';

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export function NoteCoverageWarning({ coverage }: { coverage: NoteCoverage | null | undefined }) {
  if (!coverage?.available) return null;
  const unchecked = coverage.status === 'unchecked';
  const switchedOff = unchecked && coverage.gaps.some((gap) => gap.kind === LEDGER_DISABLED);
  const listed = switchedOff ? coverage.gaps.filter((gap) => gap.kind !== LEDGER_DISABLED) : coverage.gaps;
  const { total, safetyCritical } = coverage.counts;
  if (!unchecked && total === 0) return null;

  return (
    <Alert role="status" className={switchedOff ? '[&>svg]:text-muted-foreground' : '[&>svg]:text-warning'}>
      {switchedOff ? <IconInfoCircle aria-hidden /> : <IconAlertTriangle aria-hidden />}
      <AlertTitle>
        {switchedOff
          ? 'Coverage check is off for this consultation'
          : unchecked
            ? 'Coverage was not checked for this note'
            : 'This note may be missing content'}
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <span>
          {switchedOff
            ? 'The fact ledger is turned off for this consultation, so the note was not checked against what was said. Review it against the transcript.'
            : unchecked
              ? 'The check did not run, so it may not include everything said in the consultation. Review it against the transcript.'
              : `${total} ${plural(total, 'item', 'items')} from the consultation ${plural(total, 'is', 'are')} not covered${
                  safetyCritical > 0 ? ` (${safetyCritical} safety-critical)` : ''
                }. Review before signing.`}
        </span>
        {listed.length > 0 ? (
          <details className="w-full">
            <summary className="cursor-pointer text-xs font-medium underline underline-offset-2">
              Show {listed.length} {plural(listed.length, 'gap', 'gaps')}
            </summary>
            <ul className="mt-1.5 flex flex-col gap-1.5 text-xs">
              {listed.map((gap, index) => (
                <li key={`${gap.kind}-${index}`} className="flex flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-1.5 font-medium">
                    {gap.sectionTitle ?? 'Whole note'}
                    {gap.safetyCritical ? (
                      <Badge variant="destructive" className="px-1.5 py-0 text-[0.625rem]">
                        Safety-critical
                      </Badge>
                    ) : null}
                  </span>
                  <span>{gap.detail}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
