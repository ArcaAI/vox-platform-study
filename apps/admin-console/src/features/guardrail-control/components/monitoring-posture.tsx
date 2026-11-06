'use client';

import { StatCard } from '@arcaai/ui/components/metrics/stat-card';
import { Alert, AlertDescription } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatNumber } from '@/shared/format';
import { useGuardrailPosture } from '../api/hooks';
import type { GuardrailPosture, GuardrailPostureSource } from '../api/types';
import { ControlErrorState } from './control-states';
import {
  GUARDRAIL_CHECK_MONITOR_ONLY_LABEL,
  GUARDRAIL_CHECK_OFF_LABEL,
  monitorOnlyDirections,
  postureCheckState,
  tenantLabel,
  type GuardrailPostureCheckState,
} from './guardrail-control-logic';

const SOURCE_LABEL: Record<GuardrailPostureSource, string> = { inherited: 'Inherited', override: 'Overridden', catalogue: 'Catalogue default' };

function OffBadge() {
  return <Badge variant="destructive">{GUARDRAIL_CHECK_OFF_LABEL}</Badge>;
}

function CheckStateBadge({ state }: { state: GuardrailPostureCheckState }) {
  if (state === 'off') return <OffBadge />;
  if (state === 'monitor') return <Badge variant="outline">{GUARDRAIL_CHECK_MONITOR_ONLY_LABEL}</Badge>;
  return <Badge variant="secondary">On</Badge>;
}

/** Says which direction is monitor only, in a sentence: `Inbound is…`, `Inbound and outbound are…`. */
function monitorOnlyNotice(directions: readonly string[]): string {
  const [first = '', ...rest] = directions;
  const subject = [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(' and ');
  return `${subject} ${rest.length > 0 ? 'are monitor only: their' : 'is monitor only: its'} checks are recorded, not acted on.`;
}

function PlatformSummary({ summary }: { summary: GuardrailPosture['summary'] }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Tenants" value={formatNumber(summary.tenants)} />
        <StatCard label="Tenants with overrides" value={formatNumber(summary.tenantsWithOverrides)} />
        <StatCard label="Checks off" value={formatNumber(summary.checksOff.length)} hint="off for at least one tenant" />
      </div>
      {summary.checksOff.length === 0 ? (
        <p className="text-muted-foreground text-sm">Every check is on for every tenant.</p>
      ) : (
        <Table aria-label="Checks off across tenants">
          <TableHeader>
            <TableRow>
              <TableHead>Check</TableHead>
              <TableHead className="text-right">Tenants off</TableHead>
              <TableHead>State</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {summary.checksOff.map((check) => (
              <TableRow key={check.checkId}>
                <TableCell>{check.label}</TableCell>
                <TableCell className="text-right font-mono">
                  {formatNumber(check.tenantsOff)} of {formatNumber(summary.tenants)}
                </TableCell>
                <TableCell>
                  <OffBadge />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

/** Beside the activity: what is switched on, for the chosen tenant or as the platform default. */
export function PostureSection({ tenantId, tenantNames, asOf }: { tenantId: string; tenantNames: ReadonlyMap<string, string>; asOf: string }) {
  const query = useGuardrailPosture(tenantId, asOf);
  if (query.isError) return <ControlErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const posture = query.data;
  if (!posture) {
    return (
      <div className="flex flex-col gap-3" aria-hidden>
        <div className="grid gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((card) => (
            <Skeleton key={card} className="h-24 w-full" />
          ))}
        </div>
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  const monitorOnly = monitorOnlyDirections(posture.directions);
  return (
    <div className="flex flex-col gap-3">
      {tenantId ? null : <PlatformSummary summary={posture.summary} />}
      {monitorOnly.length > 0 ? (
        <Alert>
          <AlertDescription>{monitorOnlyNotice(monitorOnly)}</AlertDescription>
        </Alert>
      ) : null}
      <Table aria-label={tenantId ? `Checks in force for ${tenantLabel(tenantId, tenantNames)}` : 'Platform default checks'}>
        <TableHeader>
          <TableRow>
            <TableHead>Check</TableHead>
            <TableHead>Direction</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Action</TableHead>
            <TableHead>Data-region action</TableHead>
            <TableHead>Source</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {posture.checks.map((check) => (
            <TableRow key={check.checkId}>
              <TableCell>{check.label}</TableCell>
              <TableCell>{check.directions.join(', ')}</TableCell>
              <TableCell>
                <CheckStateBadge state={postureCheckState(check, posture.directions)} />
                {check.locked ? (
                  <Badge variant="outline" className="ml-1">
                    Locked
                  </Badge>
                ) : null}
              </TableCell>
              <TableCell>{check.action}</TableCell>
              <TableCell>{check.dataRegionAction ?? '—'}</TableCell>
              <TableCell>{SOURCE_LABEL[check.source]}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
