'use client';

import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import Link from 'next/link';
import { useFeatureGates } from '@/shared/feature-gates/use-feature-gates';
import { formatNumber } from '@/shared/format';
import {
  guardrailActionTakenMeta,
  guardrailCategoryLabel,
  guardrailCheckLabel,
  guardrailDirectionShortLabel,
  guardrailVerdictLabel,
} from '@/shared/guardrail/labels';
import { useItemRuns } from '../../api';
import { useRunGuardrailEvaluations } from '../../api/guardrail';
import { RawJson } from './activity-detail';
import { formatDuration, formatRunCost, formatTokenPair } from './activity-format';

/** A table wrapper wider than the drawer scrolls, so it is a focusable, named region (keyboard scrolling). */
const SCROLL_REGION = 'overflow-x-auto rounded-md border focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none';

/** The AI runs that produced the viewed version, one row per workflow step. */
export function RunDetail({
  consultationId,
  itemId,
  version,
  showGuardrail = true,
}: {
  consultationId: string;
  itemId: string;
  version: number;
  /** TASK-1079 — the item detail shows the run's guardrail checks on its own Guardrail tab. */
  showGuardrail?: boolean;
}) {
  const runs = useItemRuns(consultationId, itemId, version);
  const { gates } = useFeatureGates();
  const traceLinkable = gates['console.workflowHarness.enabled'] === true;
  if (runs.isPending) return <Skeleton className="h-16 w-full" />;
  if (runs.isError || runs.data.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Run</h3>
      <div tabIndex={0} role="region" aria-label={`AI runs that produced version ${version}`} className={SCROLL_REGION}>
        <table className="w-full min-w-[40rem] text-xs">
          <caption className="sr-only">AI runs that produced version {version}</caption>
          <thead className="bg-muted/50 text-muted-foreground text-left">
            <tr>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Step
              </th>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Agent
              </th>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Model
              </th>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Outcome
              </th>
              <th scope="col" className="px-2.5 py-1.5 text-right font-semibold">
                Time
              </th>
              <th scope="col" className="px-2.5 py-1.5 text-right font-semibold">
                Tokens in/out
              </th>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Context
              </th>
              <th scope="col" className="px-2.5 py-1.5 text-right font-semibold">
                Cost
              </th>
            </tr>
          </thead>
          <tbody>
            {runs.data.map((run) => (
              <tr key={run.id} className="border-t">
                <td className="px-2.5 py-1.5">
                  {traceLinkable && run.runId ? (
                    <Link href={`/workflow-runs/${encodeURIComponent(run.runId)}`} className="underline underline-offset-4">
                      {run.nodeLabel ?? run.nodeId}
                    </Link>
                  ) : (
                    (run.nodeLabel ?? run.nodeId)
                  )}
                  {run.nodeLabel && run.nodeLabel !== run.nodeId ? <span className="text-muted-foreground block font-mono">{run.nodeId}</span> : null}
                </td>
                <td className="px-2.5 py-1.5 font-mono">{run.agentSlug || '\u2014'}</td>
                <td className="px-2.5 py-1.5 font-mono">
                  {run.model || '\u2014'}
                  {run.provider ? <span className="text-muted-foreground block">{run.provider}</span> : null}
                </td>
                <td className="px-2.5 py-1.5">
                  {run.outcome ?? '\u2014'}
                  {run.stopReason ? <span className="text-muted-foreground block font-mono">{run.stopReason}</span> : null}
                </td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{formatDuration(run.durationMs)}</td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{formatTokenPair(run.tokensIn, run.tokensOut)}</td>
                <td className="px-2.5 py-1.5 tabular-nums">
                  {run.contextWindow > 0 ? `${formatNumber(run.contextUsed)} / ${formatNumber(run.contextWindow)}` : '\u2014'}
                </td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{formatRunCost(run.costMicros)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <RawJson label="Raw run records (JSON)" json={JSON.stringify(runs.data, null, 2)} />
      {showGuardrail ? <RunGuardrailChecks consultationId={consultationId} runIds={runs.data.map((run) => run.runId)} /> : null}
    </div>
  );
}

/**
 * TASK-1050 W3b — the guardrail checks of the run(s) that produced this version: every screen of those
 * runs, direction by direction, with each check's verdict and what was done. Verdicts only, no content.
 * Asked by run (`runId` / `runKey` filters) and matched again client-side, in case a gateway ignores them.
 */
export function RunGuardrailChecks({ consultationId, runIds }: { consultationId: string; runIds: readonly string[] }) {
  const { rows, isPending, isError } = useRunGuardrailEvaluations(consultationId, runIds);
  if (runIds.length === 0 || isError) return null;
  if (isPending) return <Skeleton className="h-10 w-full" />;
  if (rows.length === 0) return null;
  return (
    <section aria-label="Guardrail checks of this run" className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Guardrail checks</h3>
      <div tabIndex={0} role="region" aria-label="Guardrail check results" className={SCROLL_REGION}>
        <table className="w-full min-w-[26rem] text-xs">
          <caption className="sr-only">Guardrail checks of the runs that produced this version</caption>
          <thead className="bg-muted/50 text-muted-foreground text-left">
            <tr>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Direction
              </th>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Check
              </th>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Verdict
              </th>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Action taken
              </th>
              <th scope="col" className="px-2.5 py-1.5 font-semibold">
                Category
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.flatMap((row) =>
              row.checks.map((check) => {
                const taken = guardrailActionTakenMeta(check.actionTaken);
                return (
                  <tr key={`${row.evaluationId}-${check.checkId}`} className="border-t">
                    <td className="px-2.5 py-1.5">{guardrailDirectionShortLabel(row.direction)}</td>
                    <td className="px-2.5 py-1.5">{guardrailCheckLabel(check.checkId)}</td>
                    <td className="px-2.5 py-1.5">{guardrailVerdictLabel(check.verdict)}</td>
                    <td className="px-2.5 py-1.5">
                      <StatusBadge label={taken.label} colorRole={taken.role} />
                    </td>
                    <td className="text-muted-foreground px-2.5 py-1.5">{check.category ? guardrailCategoryLabel(check.category) : '—'}</td>
                  </tr>
                );
              }),
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
