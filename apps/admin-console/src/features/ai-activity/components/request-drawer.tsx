'use client';

import { useId } from 'react';
import { IconCopy } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { StatusBadge } from '@/shared/ai-platform/badges';
import { formatBytes } from '@/shared/format';
import { formatLatency, pluralize } from '@/shared/ai-platform/format';
import { GatewayError } from '@/shared/api';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { useInferenceRequest } from '../api/hooks';
import { agentLabel, attemptLabel, computeSourceLabel, errorClassLabel, statusLabel, statusTone, taskLabel, tierLabel } from '../api/labels';
import type { InferenceAttemptCompute, InferenceRequestAttempt, InferenceRequestDetail, InferenceRequestTier } from '../api/types';

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB');
const localityLabel = (locality: string | null) => (locality === 'cloud' ? 'Cloud' : locality === 'local' ? 'Self-hosted' : 'Unknown location');
const pseudonymizedLabel = (value: boolean | null) => (value === null ? 'Pseudonymized: Unknown' : `Pseudonymized: ${value ? 'Yes' : 'No'}`);

/** The last successful attempt across all tiers: the one whose compute is the request's compute. */
function servedAttempt(detail: InferenceRequestDetail): InferenceRequestAttempt | null {
  for (const tier of [...detail.tiers].reverse()) {
    const ok = [...tier.attempts].reverse().find((attempt) => attempt.status === 'ok');
    if (ok) return ok;
  }
  return null;
}

function patientData(detail: InferenceRequestDetail): string {
  const cloud = detail.tiers.filter((tier) => tier.attempts[0]?.locality === 'cloud').length;
  const local = detail.tiers.filter((tier) => tier.attempts[0]?.locality === 'local').length;
  const parts: string[] = [];
  if (cloud > 0) parts.push(`Pseudonymized for ${pluralize(cloud, 'cloud candidate')}`);
  if (local > 0) parts.push(`raw for ${pluralize(local, 'self-hosted candidate')}`);
  return parts.length > 0 ? parts.join(' · ') : 'Not recorded';
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-3 py-1.5">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="min-w-0 text-right text-sm break-words">{children}</dd>
    </div>
  );
}

function ComputeRow({ label, value, source }: { label: string; value: string; source: string | null }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <dt>{label}</dt>
      <dd className="flex items-center gap-2">
        <span className="tabular-nums">{value}</span>
        <StatusBadge tone={source === 'measured' ? 'ok' : 'neutral'}>{computeSourceLabel(source)}</StatusBadge>
      </dd>
    </div>
  );
}

function seconds(value: number | null) {
  return value === null ? '—' : `${value.toFixed(1)} s`;
}

function ComputeSection({ compute, ranOnCloud }: { compute: InferenceAttemptCompute; ranOnCloud: boolean }) {
  return (
    <section aria-label="Compute for the served attempt" className="flex flex-col gap-1">
      <h3 className="text-sm font-medium">Compute for the served attempt</h3>
      <dl className="divide-y rounded-md border px-3">
        <ComputeRow label="GPU time" value={seconds(compute.gpuSeconds)} source={compute.gpuSource} />
        <ComputeRow label="GPU memory, peak" value={compute.memoryMb === null ? '—' : formatBytes(compute.memoryMb * 1024 * 1024)} source={compute.memorySource} />
        <ComputeRow label="CPU time" value={seconds(compute.cpuSeconds)} source={compute.cpuSource} />
      </dl>
      {ranOnCloud ? <p className="text-muted-foreground text-xs">A cloud vendor&rsquo;s compute is not reported to HOPE.</p> : null}
    </section>
  );
}

function TierCard({ tier }: { tier: InferenceRequestTier }) {
  const uid = useId();
  const first = tier.attempts[0];
  const served = tier.attempts.some((attempt) => attempt.status === 'ok');
  // N-4: one attempt can hold many calls (a window scan), so the count comes from the server, not the rows.
  const attemptCount = tier.retries + 1;
  return (
    <section aria-labelledby={`${uid}-h`} className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={`${uid}-h`} className="text-sm font-medium">
            {tierLabel(tier.candidateKind)}
          </h3>
          <p className="text-muted-foreground text-xs">
            <span className="font-mono">{tier.model ?? 'Unnamed model'}</span> on {tier.provider}
          </p>
          <p className="text-muted-foreground text-xs">
            <span>{localityLabel(first?.locality ?? null)}</span> · <span>{pseudonymizedLabel(first?.pseudonymized ?? null)}</span>
            {first?.endpointHost ? <> · <span className="font-mono">{first.endpointHost}</span></> : null}
          </p>
        </div>
        <StatusBadge tone={served ? 'ok' : 'bad'}>
          {served ? 'Served' : 'Failed'} · {pluralize(attemptCount, 'attempt')}
        </StatusBadge>
      </div>
      {tier.attempts.length > attemptCount ? (
        <p className="text-muted-foreground text-xs">{`${tier.attempts.length.toLocaleString('en-US')} model calls for ${attemptCount === 1 ? 'this attempt' : 'these attempts'}, not retries.`}</p>
      ) : null}
      <Table aria-label={`Attempts, ${tierLabel(tier.candidateKind)}`}>
        <TableHeader>
          <TableRow>
            <TableHead>Attempt</TableHead>
            <TableHead>Result</TableHead>
            <TableHead>Error class</TableHead>
            <TableHead>Latency</TableHead>
            <TableHead>Started</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tier.attempts.map((attempt) => (
            <TableRow key={attempt.id}>
              <TableCell>{attemptLabel(attempt.attempt)}</TableCell>
              <TableCell>
                <StatusBadge tone={statusTone(attempt.status)}>{statusLabel(attempt.status)}</StatusBadge>
              </TableCell>
              <TableCell>{attempt.status === 'ok' ? '—' : errorClassLabel(attempt.errorClass, attempt.httpStatus)}</TableCell>
              <TableCell className="tabular-nums">{formatLatency(attempt.totalMs)}</TableCell>
              <TableCell className="font-mono text-xs">{time(attempt.startedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function DrawerBody({ detail }: { detail: InferenceRequestDetail }) {
  const served = servedAttempt(detail);
  const tiers = [...detail.tiers].sort((a, b) => a.tier - b.tier);
  const traceId = tiers.flatMap((tier) => tier.attempts).find((attempt) => attempt.traceId)?.traceId;
  const lastServedTier = tiers.find((tier) => tier.attempts.some((attempt) => attempt.id === served?.id));
  return (
    <div className="flex flex-col gap-5">
      <dl className="divide-y rounded-md border px-3">
        <Row label="Status">
          <StatusBadge tone={statusTone(detail.status)}>{statusLabel(detail.status)}</StatusBadge>
        </Row>
        <Row label="Served by">
          {detail.model ? (
            <>
              <span className="font-mono">{detail.model}</span> · {detail.provider}
            </>
          ) : (
            'Not served'
          )}
        </Row>
        <Row label="Tier">{tierLabel(detail.servingTier)}</Row>
        <Row label="Agent">
          <span className={detail.agentSlug ? 'font-mono' : undefined}>{agentLabel(detail.agentSlug)}</span>
        </Row>
        <Row label="Task">{taskLabel(detail.service)}</Row>
        <Row label="Attempts">{`${detail.attemptCount} across ${pluralize(tiers.length, 'candidate')}`}</Row>
        <Row label="Total latency">{formatLatency(detail.totalLatencyMs)}</Row>
        <Row label="Patient data">{patientData(detail)}</Row>
        {traceId ? (
          <Row label="Trace id">
            <span className="font-mono text-xs">{traceId}</span>
          </Row>
        ) : null}
      </dl>

      <section aria-label="Inference order" className="flex flex-col gap-1.5">
        <h3 className="text-sm font-medium">Inference order</h3>
        <p className="text-muted-foreground text-xs">Each candidate is tried in order until one succeeds.</p>
        <ol className="flex flex-wrap items-center gap-2 text-sm">
          {tiers.map((tier, index) => {
            const ok = tier.attempts.some((attempt) => attempt.status === 'ok');
            return (
              <li key={tier.tier} className="flex items-center gap-2">
                {index > 0 ? <span aria-hidden>→</span> : null}
                <span>{tierLabel(tier.candidateKind)}</span>
                <StatusBadge tone={ok ? 'ok' : 'bad'}>{ok ? 'Served' : 'Failed'}</StatusBadge>
              </li>
            );
          })}
        </ol>
      </section>

      {tiers.map((tier) => (
        <TierCard key={`${tier.tier}-${tier.candidateKind}`} tier={tier} />
      ))}

      {served ? (
        <ComputeSection compute={served.compute} ranOnCloud={lastServedTier?.attempts[0]?.locality === 'cloud'} />
      ) : (
        <p className="text-muted-foreground text-sm">No attempt succeeded, so there is no compute to show.</p>
      )}
    </div>
  );
}

export function RequestDrawer({ requestId, tenantId, onClose }: { requestId: string | null; tenantId?: string; onClose: () => void }) {
  const query = useInferenceRequest(requestId, tenantId);
  const gone = query.error instanceof GatewayError && query.error.isNotFound;
  return (
    <DetailDrawer
      open={requestId !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      size="lg"
      title={`Request ${requestId ?? ''}`}
      meta={query.data ? <span>{[query.data.tenantName, taskLabel(query.data.service), new Date(query.data.startedAt).toLocaleString()].filter(Boolean).join(' · ')}</span> : undefined}
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => {
              void navigator.clipboard?.writeText(requestId ?? '');
              toast.success('Request id copied');
            }}
          >
            <IconCopy aria-hidden />
            Copy request id
          </Button>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      {query.isPending ? (
        <div role="status" aria-label="Loading request" className="flex flex-col gap-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : gone ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium">This request is no longer available</p>
          <p className="text-muted-foreground text-sm">The link may be from an old export, or the request is outside the time kept.</p>
        </div>
      ) : query.error ? (
        <div role="alert" className="flex flex-col gap-2">
          <p className="text-destructive text-sm">Could not load this request. {query.error.message}</p>
          <div>
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        </div>
      ) : query.data ? (
        <DrawerBody detail={query.data} />
      ) : null}
    </DetailDrawer>
  );
}
