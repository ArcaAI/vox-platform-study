'use client';

/**
 * TASK-1111 — the coverage warning on the case note.
 *
 * The harness's coverage check either left gaps in the note or did not run (`unchecked`: no fact
 * ledger, or the note was written before the encounter's final transcript). Either way the note can
 * look complete while it is not (BUG-068). Advisory only (OD-4): it names what is missing and leaves
 * signing to the clinician. Announced politely — information, not an emergency.
 */

import { IconAlertTriangle } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import type { NoteCoverage } from '../../api/note-coverage';

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export function NoteCoverageWarning({ coverage }: { coverage: NoteCoverage | null | undefined }) {
  if (!coverage?.available) return null;
  const unchecked = coverage.status === 'unchecked';
  const { total, safetyCritical } = coverage.counts;
  if (!unchecked && total === 0) return null;

  return (
    <Alert role="status" className="[&>svg]:text-warning">
      <IconAlertTriangle aria-hidden />
      <AlertTitle>{unchecked ? 'Coverage was not checked for this note' : 'This note may be missing content'}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <span>
          {unchecked
            ? 'The check did not run, so it may not include everything said in the consultation. Review it against the transcript.'
            : `${total} ${plural(total, 'item', 'items')} from the consultation ${plural(total, 'is', 'are')} not covered${
                safetyCritical > 0 ? ` (${safetyCritical} safety-critical)` : ''
              }. Review before signing.`}
        </span>
        {coverage.gaps.length > 0 ? (
          <details className="w-full">
            <summary className="cursor-pointer text-xs font-medium underline underline-offset-2">
              Show {coverage.gaps.length} {plural(coverage.gaps.length, 'gap', 'gaps')}
            </summary>
            <ul className="mt-1.5 flex flex-col gap-1.5 text-xs">
              {coverage.gaps.map((gap, index) => (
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
