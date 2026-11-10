'use client';

import { IconRadar2 } from '@tabler/icons-react';
import { Fragment, useId, type ReactNode } from 'react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { formatDateTime, formatRelativeTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useGuardrailConfig, useGuardrailStatus, useHopeServiceReadiness, useNlpStatus, type HopeModelReadiness } from '../../api/hope-service-details';
import type { HopeService } from '../../api/hope-services';

/**
 * ⚠ DEFENSIVE RENDERING — READ BEFORE EDITING.
 *
 * The guardrail and NLP documents are owned by the Python services and proxied verbatim by the
 * gateway. The console never validates or narrows them: it recognises status-like fields well
 * enough to badge them and falls back to a readable key/value tree for everything else. A renamed
 * field, a new nested object or a null where a string used to be must DEGRADE a panel, not crash
 * the page, so no schema, no required fields and no non-null assertions here.
 */

const STATUS_KEYS = new Set(['status', 'state', 'health']);
const HEALTHY = new Set(['healthy', 'ok', 'up', 'ready', 'pass', 'passing', 'available', 'online']);
const UNHEALTHY = new Set(['unhealthy', 'error', 'down', 'fail', 'failing', 'unavailable', 'offline']);
const DEGRADED = new Set(['degraded', 'warning', 'warn', 'partial', 'starting', 'loading', 'pending']);

type BadgeVariant = 'default' | 'secondary' | 'outline' | 'destructive';

function statusVariant(value: string): BadgeVariant {
  const normalized = value.trim().toLowerCase();
  if (HEALTHY.has(normalized)) return 'default';
  if (UNHEALTHY.has(normalized)) return 'destructive';
  if (DEGRADED.has(normalized)) return 'secondary';
  return 'outline';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function LeafValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-muted-foreground">empty</span>;
    return <>{value.map((entry) => (isPlainRecord(entry) ? JSON.stringify(entry) : String(entry))).join(', ')}</>;
  }
  if (typeof value === 'boolean') return <>{value ? 'true' : 'false'}</>;
  if (typeof value === 'object') return <>{JSON.stringify(value)}</>;
  return <>{String(value)}</>;
}

/** Recursive key/value tree over an upstream document; nested objects become nested lists. */
export function UpstreamDocument({ document }: { document: Record<string, unknown> }) {
  const entries = Object.entries(document);
  if (entries.length === 0) return <p className="text-muted-foreground text-sm">The service returned an empty document.</p>;
  return (
    <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5">
      {entries.map(([key, value]) => (
        <Fragment key={key}>
          <dt className="text-muted-foreground font-mono text-xs break-all">{key}</dt>
          <dd className="min-w-0 font-mono text-xs">
            {typeof value === 'string' && STATUS_KEYS.has(key.trim().toLowerCase()) ? (
              <Badge variant={statusVariant(value)}>{value}</Badge>
            ) : isPlainRecord(value) ? (
              <div className="border-border/60 flex flex-col gap-1 border-l pl-3">
                <UpstreamDocument document={value} />
              </div>
            ) : (
              <LeafValue value={value} />
            )}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

function DocumentSkeleton({ label, rows = 5 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-4">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      ))}
    </div>
  );
}

function Panel({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  const uid = useId();
  return (
    <section aria-labelledby={`${uid}-title`} className="bg-card flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-col gap-1">
        <h2 id={`${uid}-title`} className="text-sm font-medium">
          {title}
        </h2>
        {description ? <p className="text-muted-foreground text-xs">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

function UpstreamPanel({
  title,
  description,
  loadingLabel,
  errorTitle,
  query,
  rows,
  children,
}: {
  title: string;
  description?: string;
  loadingLabel: string;
  errorTitle: string;
  query: { isPending: boolean; error: Error | null; refetch: () => unknown };
  rows?: number;
  children: ReactNode;
}) {
  if (query.isPending) return <DocumentSkeleton label={loadingLabel} rows={rows} />;
  if (query.error) return <ErrorState title={errorTitle} error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <Panel title={title} description={description}>
      {children}
    </Panel>
  );
}

/** Guardrail › Configuration: the service's status document and its two config documents. Independent reads. */
export function GuardrailConfigurationPanel() {
  const status = useGuardrailStatus();
  const config = useGuardrailConfig();
  return (
    <div className="flex flex-col gap-4">
      <UpstreamPanel
        title="Guardrail status"
        description="Checks the guardrail service reports about itself."
        loadingLabel="Loading the guardrail status"
        errorTitle="Couldn’t load the guardrail status"
        query={status}
      >
        {status.data ? <UpstreamDocument document={status.data} /> : null}
      </UpstreamPanel>
      <UpstreamPanel
        title="Guardrail configuration"
        description="Read-only. Rules, judge prompts and parameters are edited on Guardrail control."
        loadingLabel="Loading the guardrail configuration"
        errorTitle="Couldn’t load the guardrail configuration"
        query={config}
        rows={4}
      >
        {config.data ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <h3 className="text-muted-foreground text-xs font-medium uppercase">Medical validation</h3>
              <UpstreamDocument document={config.data.medicalValidation ?? {}} />
            </div>
            <div className="flex flex-col gap-2">
              <h3 className="text-muted-foreground text-xs font-medium uppercase">Analysis types</h3>
              <UpstreamDocument document={config.data.analysisTypes ?? {}} />
            </div>
          </div>
        ) : null}
      </UpstreamPanel>
    </div>
  );
}

/** NLP › Models: per-model checks with load status. */
export function NlpModelHealthPanel() {
  const status = useNlpStatus();
  return (
    <UpstreamPanel
      title="Model health"
      description="Per-model checks with load status."
      loadingLabel="Loading the model health"
      errorTitle="Couldn’t load the model health"
      query={status}
    >
      {status.data ? <UpstreamDocument document={status.data} /> : null}
    </UpstreamPanel>
  );
}

const READINESS_META: Record<HopeModelReadiness, { label: string; variant: BadgeVariant }> = {
  ready: { label: 'Ready', variant: 'default' },
  loadable: { label: 'Loadable', variant: 'secondary' },
  engine_down: { label: 'Engine down', variant: 'destructive' },
  weights_missing: { label: 'Weights missing', variant: 'destructive' },
  credential_missing: { label: 'No credential', variant: 'destructive' },
  unknown: { label: 'Not measured', variant: 'outline' },
};

/**
 * Readiness: the platform's LAST observation of this service's models. It is a stored snapshot, not
 * a live probe, so when it was taken is always shown; "Refresh" on the page takes a new one.
 */
export function ReadinessPanel({ service }: { service: HopeService }) {
  const readiness = useHopeServiceReadiness();
  if (readiness.isPending) {
    return (
      <div role="status" aria-label="Loading readiness" className="flex flex-col gap-3">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-10 w-full" />
        ))}
      </div>
    );
  }
  if (readiness.error) return <ErrorState title="Couldn’t load readiness" error={readiness.error} onRetry={() => void readiness.refetch()} />;

  const checkedAt = readiness.data?.checkedAt ?? null;
  if (!checkedAt) {
    return <EmptyState icon={IconRadar2} title="No readiness check yet" description="Use Refresh to run one. Nothing here says whether the models are ready until it has." />;
  }
  const mine = new Set(service.models.flatMap((model) => [model.id, model.slug]));
  const models = (readiness.data?.models ?? []).filter((model) => mine.has(model.id) || mine.has(model.slug));

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground text-sm">
        Last observed <span title={formatDateTime(checkedAt)}>{formatRelativeTime(checkedAt)}</span>.
      </p>
      <Panel title="Model readiness">
        {models.length === 0 ? (
          <p className="text-muted-foreground text-sm">No model of this service was observed.</p>
        ) : (
          <ul>
            {models.map((model) => {
              const meta = READINESS_META[model.readiness] ?? READINESS_META.unknown;
              return (
                <li key={model.id} className="flex flex-col gap-1 border-b py-3 last:border-b-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm">{model.slug}</span>
                    <Badge variant={meta.variant}>{meta.label}</Badge>
                  </div>
                  <span className="text-muted-foreground text-xs">
                    {model.provider ?? 'No provider'} · {model.taskType}
                  </span>
                  {model.detail ? <span className="text-muted-foreground text-xs">{model.detail}</span> : null}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
