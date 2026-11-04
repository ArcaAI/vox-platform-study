import { formatNumber } from '@/shared/format';

/** `Aggregates.guardrail` (W2e, `ActivityGuardrailAggregatesResponse`): counts only. */
export interface GuardrailAggregates {
  evaluations: number;
  warn: number;
  block: number;
  unverified: number;
  openNotices: number;
}

/**
 * TASK-1050 W3b, TASK-1149 — the consultation's guardrail counts, on the totals line beside the AI
 * telemetry: every evaluation, those decided warn / block / unverified, and the notices still open.
 * Renders nothing when the gateway did not record them.
 */
export function GuardrailStatCard({ aggregates }: { aggregates: GuardrailAggregates | undefined }) {
  if (!aggregates) return null;
  return (
    <div className="flex shrink-0 items-baseline gap-1.5">
      <dt className="text-muted-foreground">Guardrail</dt>
      <dd className="flex items-baseline gap-1.5 tabular-nums">
        <span className="font-medium">{`${formatNumber(aggregates.evaluations)} checked`}</span>
        <span className="text-muted-foreground">
          {`${formatNumber(aggregates.warn)} warned · ${formatNumber(aggregates.block)} blocked · ${formatNumber(aggregates.unverified)} unverified · ${formatNumber(aggregates.openNotices)} open notices`}
        </span>
      </dd>
    </div>
  );
}
