'use client';

import { useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { IconArrowLeft, IconPlayerPause, IconTestPipe } from '@tabler/icons-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@arcaai/ui/components/shadcn/alert-dialog';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { formatDateTime, formatDurationMs, formatNumber, formatPercent, formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { ErrorState } from '@/shared/state/error-state';
import { useProviderConnection, usePutProviderConnection, useTestProviderConnection } from '../../api/hooks';
import { GOVERNANCE_REASON_MAX, GOVERNANCE_REASON_MIN, type ConnectionAction } from '../../api/provider-plane';
import { useActivitySummary, useActivityWindow, useAllProviderConnections, useConnectionActions, useDeleteProviderRows } from '../../api/provider-plane-hooks';
import { authModeOf, connectionSlugOf, gatewayErrorCode, type ConnectionGovernance, type ProviderConnection, type TestProviderConnectionResult, type UpsertProviderConnectionRequest } from '../../api/types';
import { capabilityLabel, findProviderGroup, groupProviders, maskedKey, type ProviderGroup } from '../../model/provider-catalogue';
import { ConnectionModelsEditor } from '../connection-models-editor';
import { ProviderScopeNotice } from '../provider-scope-notice';
import type { ResolvedProviderScope } from '../use-provider-scope';
import { problemOfError, problemOfProbe } from './endpoint-problems';
import { ProviderStatusBadge, PseudonymizedNotice, RawPatientDataNotice, capabilitiesText, splitTenantProviders } from './tenant-parts';

const TABS = ['overview', 'models', 'activity', 'settings'] as const;
type DetailTab = (typeof TABS)[number];

const ACTION_WORDS: Readonly<Record<ConnectionAction['action'], string>> = {
  SUSPEND: 'Suspended',
  RESTORE: 'Suspension lifted',
  EDIT: 'Edited',
  DELETE: 'Deleted',
};

/**
 * TASK-1166 W5-C1-T — the tenant's own endpoint (`/ai-providers/[id]`, tenant view; board
 * `AIProviders-Tenant-Suspended`). Overview · Models · Activity · Settings, with HOPE's changes (D-2)
 * and, when HOPE suspended it, who, when and why (OD-10: the tenant may edit it but cannot turn it
 * back on — the gateway answers 409 `CONNECTION_SUSPENDED`). A built-in opened here is a read-only
 * summary: no address, no key, nothing to edit.
 */
export function YourEndpointDetail({ id, scope, initialTab }: { id: string; scope: ResolvedProviderScope; initialTab?: string }) {
  const connections = useAllProviderConnections(scope.tenantId);
  const groups = useMemo(() => groupProviders(connections.rows), [connections.rows]);
  const { builtIn, own } = useMemo(() => splitTenantProviders(groups), [groups]);
  const mine = findProviderGroup(own, id);
  const builtInGroup = mine ? undefined : findProviderGroup(builtIn, id);
  const banner = scope.elevated ? <ProviderScopeNotice scope={scope} /> : undefined;

  if (connections.isLoading) return <DetailSkeleton />;
  if (connections.isError) {
    return (
      <ScreenTemplate header={<PageHeader title="Provider" />} statusBanner={banner}>
        <ErrorState title="Couldn’t load this endpoint" error={connections.error} onRetry={connections.refetch} />
      </ScreenTemplate>
    );
  }
  if (mine) return <OwnEndpoint group={mine} scope={scope} banner={banner} initialTab={initialTab} />;
  if (builtInGroup) return <BuiltInSummary group={builtInGroup} banner={banner} />;
  return (
    <ScreenTemplate header={<PageHeader title="Provider" />} statusBanner={banner}>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Endpoint not found</EmptyTitle>
          <EmptyDescription>There is no endpoint with this id in {scope.label}. It may have been deleted.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild variant="outline">
            <Link href="/ai-providers">
              <IconArrowLeft aria-hidden />
              Back to Providers
            </Link>
          </Button>
        </EmptyContent>
      </Empty>
    </ScreenTemplate>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden data-testid="endpoint-detail-skeleton">
      <Skeleton className="h-8 w-64 max-w-full" />
      <Skeleton className="h-4 w-80 max-w-full" />
      <Skeleton className="h-9 w-96 max-w-full" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
      <Skeleton className="h-32 w-full" />
    </div>
  );
}

function kindWord(group: ProviderGroup): string {
  return group.kind === 'cloud' ? 'Cloud' : 'Self-hosted';
}

// ── Built-in, read-only ───────────────────────────────────────────────────────

function BuiltInSummary({ group, banner }: { group: ProviderGroup; banner: React.ReactNode }) {
  return (
    <ScreenTemplate
      header={
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {group.name} <ProviderStatusBadge status={group.status} />
            </span>
          }
          meta={
            <span>
              Built-in · {group.typeLabel} · {kindWord(group)}
            </span>
          }
          actions={
            <Button asChild variant="outline">
              <Link href="/ai-providers">Back to Providers</Link>
            </Button>
          }
        />
      }
      statusBanner={banner}
    >
      <Card size="sm" className="max-w-2xl">
        <CardHeader>
          <CardTitle className="text-sm">Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Type</dt>
            <dd>
              {group.typeLabel} · {kindWord(group)}
            </dd>
            <dt className="text-muted-foreground">Capabilities</dt>
            <dd>{capabilitiesText(group)}</dd>
            <dt className="text-muted-foreground">Status</dt>
            <dd>
              <ProviderStatusBadge status={group.status} />
              {group.healthCheckedAt ? <span className="text-muted-foreground ml-2 text-xs">Checked {formatRelativeTime(group.healthCheckedAt)}</span> : null}
            </dd>
            <dt className="text-muted-foreground">Models</dt>
            <dd>{group.modelCount === null ? 'Listed by HOPE' : `${group.modelCount} ${group.modelCount === 1 ? 'model' : 'models'}`}</dd>
          </dl>
          <p className="text-muted-foreground mt-4 text-xs">HOPE runs this provider. Its address and keys are managed by HOPE and can’t be changed here.</p>
        </CardContent>
      </Card>
    </ScreenTemplate>
  );
}

// ── The tenant's own endpoint ─────────────────────────────────────────────────

function OwnEndpoint({ group, scope, banner, initialTab }: { group: ProviderGroup; scope: ResolvedProviderScope; banner: React.ReactNode; initialTab?: string }) {
  const first = group.rows[0]!;
  const slug = connectionSlugOf(first);
  const [tab, setTab] = useState<DetailTab>((TABS as readonly string[]).includes(initialTab ?? '') ? (initialTab as DetailTab) : 'overview');
  // The single-row read carries `governance` and the declared models; the list read does not.
  const detail = useProviderConnection(first.service, slug, scope.tenantId);
  const governance = detail.data?.data.governance ?? first.governance ?? null;
  const suspended = governance?.state === 'SUSPENDED';
  const status = suspended ? 'suspended' : group.status;
  const probe = useTestProviderConnection();

  function testConnection() {
    probe.mutate(
      { service: first.service, slug, body: {}, tenantId: scope.tenantId },
      {
        onSuccess: (result) => {
          const problem = problemOfProbe(result, undefined);
          if (!problem || problem.key === 'no-model-list') toast.success(`${group.name}: ${result.message}`);
          else toast.error(`${problem.title}. ${result.message}`);
        },
        onError: (error) => toast.error(problemOfError(error, undefined).title),
      },
    );
  }

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as DetailTab)} className="flex min-h-0 flex-1 flex-col">
      <ScreenTemplate
        header={
          <PageHeader
            title={
              <span className="flex flex-wrap items-center gap-2">
                {group.name} <ProviderStatusBadge status={status} />
              </span>
            }
            meta={
              <span>
                Your endpoint · {group.typeLabel} · {kindWord(group)}
              </span>
            }
            actions={
              <>
                <Button variant="outline" onClick={testConnection} disabled={probe.isPending}>
                  {probe.isPending ? <Spinner /> : <IconTestPipe aria-hidden />}
                  Test connection
                </Button>
                <Button onClick={() => setTab('settings')}>Edit</Button>
              </>
            }
          />
        }
        statusBanner={
          banner || suspended ? (
            <div className="flex flex-col gap-3">
              {banner}
              {suspended && governance ? <SuspendedBlock governance={governance} /> : null}
            </div>
          ) : undefined
        }
        tabs={
          <TabsList variant="line">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="models">Models</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
        }
      >
        <TabsContent value="overview">
          <Overview group={group} scope={scope} slug={slug} detailRow={detail.data?.data} />
        </TabsContent>
        <TabsContent value="models">
          <div className="flex flex-col gap-6">
            {group.rows.map((row) => (
              <ModelsForRow
                key={row.service}
                row={row}
                tenantId={scope.tenantId}
                selfHost={group.kind === 'self-hosted'}
                // The header's Test connection probes the first row; its listing feeds "Derive from provider" (TASK-1150).
                probe={row.service === first.service && probe.data?.ok ? probe.data : undefined}
              />
            ))}
          </div>
        </TabsContent>
        <TabsContent value="activity">
          <Card size="sm" className="max-w-2xl">
            <CardHeader>
              <CardTitle className="text-sm">Requests and attempts</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col items-start gap-3 text-sm">
              <p className="text-muted-foreground">Every request your team sent to {group.name}, with its attempts, failures and latency.</p>
              <Button asChild variant="outline">
                <Link href={`/ai-activity?provider=${encodeURIComponent(group.provider)}`}>Open Inference activity</Link>
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="settings">
          <Settings group={group} scope={scope} suspended={suspended} />
        </TabsContent>
      </ScreenTemplate>
    </Tabs>
  );
}

function SuspendedBlock({ governance }: { governance: ConnectionGovernance }) {
  const uid = useId();
  return (
    <section aria-labelledby={`${uid}-title`} className="border-destructive/40 bg-destructive/5 flex flex-col gap-3 rounded-md border p-4 text-sm">
      <h2 id={`${uid}-title`} className="flex items-center gap-2 font-medium">
        <IconPlayerPause aria-hidden className="text-destructive size-4" />
        HOPE suspended this endpoint
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <dt className="text-muted-foreground">Suspended by</dt>
        <dd>{governance.actorName}</dd>
        <dt className="text-muted-foreground">When</dt>
        <dd>
          {formatDateTime(governance.at)} ({formatRelativeTime(governance.at)})
        </dd>
        <dt className="text-muted-foreground">Reason</dt>
        <dd>“{governance.reason}”</dd>
      </dl>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1">
          <p className="font-medium">What this means</p>
          <p className="text-muted-foreground">No requests go to this endpoint. Work that used it moves to the next step of the inference order.</p>
        </div>
        <div className="flex flex-col gap-1">
          <p className="font-medium">What to do</p>
          <p className="text-muted-foreground">
            Fix the server, or update its address or key under Edit. Run Test connection, then ask HOPE support to lift the suspension. Only HOPE can lift
            it.
          </p>
        </div>
      </div>
      <p className="font-medium">Contact HOPE support to lift the suspension once the endpoint works again.</p>
    </section>
  );
}

function Overview({ group, scope, slug, detailRow }: { group: ProviderGroup; scope: ResolvedProviderScope; slug: string; detailRow?: ProviderConnection }) {
  const first = group.rows[0]!;
  const window = useActivityWindow(24, scope.tenantId);
  const summary = useActivitySummary({ ...window, connectionId: first.id }, Boolean(first.id));
  const actions = useConnectionActions(first.service, slug, scope.tenantId);
  const models = detailRow?.models;
  const auth = group.kind === 'self-hosted' ? authModeOf(first) : 'bearer';

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Details</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Type</dt>
              <dd>
                {group.typeLabel} · {kindWord(group)}
              </dd>
              {group.kind === 'self-hosted' ? (
                <>
                  <dt className="text-muted-foreground">Address</dt>
                  <dd className="font-mono text-xs break-all">{group.baseUrl ?? 'No address'}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">Authentication</dt>
              <dd>{auth === 'none' ? 'None' : `API key · ${maskedKey(group.hasKey, group.keyVersion)}`}</dd>
              <dt className="text-muted-foreground">Capabilities</dt>
              <dd>{capabilitiesText(group)}</dd>
              <dt className="text-muted-foreground">Models</dt>
              <dd>
                {models
                  ? models.length === 0
                    ? 'None declared yet'
                    : models
                        .map((model) => (model.capabilities.contextLength ? `${model.name} · context ${formatNumber(model.capabilities.contextLength)}` : model.name))
                        .join(', ')
                  : group.modelCount !== null
                    ? `${group.modelCount}`
                    : '—'}
              </dd>
              <dt className="text-muted-foreground">Timeout</dt>
              <dd>{first.timeoutS !== null ? `${first.timeoutS} s` : 'Default'}</dd>
            </dl>
          </CardContent>
        </Card>
        <div className="flex flex-col gap-4">
          {group.kind === 'self-hosted' ? <RawPatientDataNotice variant="detail" /> : <PseudonymizedNotice />}
          <Card size="sm">
            <CardHeader>
              <CardTitle className="text-sm">Health, last 24 hours</CardTitle>
            </CardHeader>
            <CardContent>
              {summary.isLoading ? (
                <div className="grid grid-cols-3 gap-3" aria-hidden>
                  {Array.from({ length: 3 }, (_, index) => (
                    <Skeleton key={index} className="h-12 w-full" />
                  ))}
                </div>
              ) : summary.isError || !summary.data ? (
                <p className="text-muted-foreground text-sm">Health isn’t available right now.</p>
              ) : (
                <dl className="grid grid-cols-3 gap-3 text-sm">
                  <Stat label="Attempts" value={formatNumber(summary.data.attempts)} />
                  <Stat label="Failed" value={summary.data.failurePct === null ? '—' : formatPercent(summary.data.failurePct)} />
                  <Stat label="p95 latency" value={summary.data.p95LatencyMs === null ? '—' : formatLatency(summary.data.p95LatencyMs)} />
                </dl>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
      <ChangesByHope query={actions} />
    </div>
  );
}

function formatLatency(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : formatDurationMs(ms);
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-lg font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function ChangesByHope({ query }: { query: ReturnType<typeof useConnectionActions> }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-medium">Changes made by HOPE</h2>
      {query.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : query.isError ? (
        <p className="text-muted-foreground text-sm">The change history isn’t available right now.</p>
      ) : (query.data ?? []).length === 0 ? (
        <p className="text-muted-foreground text-sm">HOPE hasn’t changed this endpoint.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table aria-label="Changes made by HOPE">
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>What changed</TableHead>
                <TableHead>Reason given</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data!.map((action) => (
                <TableRow key={action.id}>
                  <TableCell className="whitespace-nowrap">{formatDateTime(action.createdAt)}</TableCell>
                  <TableCell>{action.actorName}</TableCell>
                  <TableCell>{action.changedFields.length > 0 ? `${ACTION_WORDS[action.action]}: ${action.changedFields.join(', ')}` : ACTION_WORDS[action.action]}</TableCell>
                  <TableCell className="max-w-md">{action.reason}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="text-muted-foreground text-xs">HOPE notifies your tenant admins whenever it suspends, edits or deletes one of your endpoints, and records who acted and why.</p>
    </section>
  );
}

function ModelsForRow({ row, tenantId, selfHost, probe }: { row: ProviderConnection; tenantId: string; selfHost: boolean; probe?: TestProviderConnectionResult }) {
  const slug = connectionSlugOf(row);
  const detail = useProviderConnection(row.service, slug, tenantId);
  const label = capabilityLabel(row.service);
  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-medium">{label}</h2>
      {detail.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : detail.isError ? (
        <ErrorState title={`Couldn’t load the ${label} models`} error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <ConnectionModelsEditor
          service={row.service}
          slug={slug}
          label={label}
          tenantId={tenantId}
          models={detail.data?.data.models ?? []}
          selfHost={selfHost}
          discoveredModels={probe?.discoveredModels}
          discoveredCapabilities={probe?.discoveredCapabilities}
          listingMissing={probe !== undefined && probe.discoveredModels === undefined}
        />
      )}
    </section>
  );
}

// ── Settings ──────────────────────────────────────────────────────────────────

function ReasonField({ id, value, onChange, error }: { id: string; value: string; onChange: (value: string) => void; error: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>Reason (required when acting for this tenant)</Label>
      <Textarea
        id={id}
        value={value}
        maxLength={GOVERNANCE_REASON_MAX}
        className="min-h-16 resize-none"
        aria-invalid={error || undefined}
        aria-describedby={`${id}-help`}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={`${id}-help`} className={error ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
        {error ? `Write at least ${GOVERNANCE_REASON_MIN} characters.` : 'Recorded and shown to the tenant’s admins.'}
      </p>
    </div>
  );
}

function reasonOk(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= GOVERNANCE_REASON_MIN && trimmed.length <= GOVERNANCE_REASON_MAX;
}

function Settings({ group, scope, suspended }: { group: ProviderGroup; scope: ResolvedProviderScope; suspended: boolean }) {
  const uid = useId();
  const router = useRouter();
  const put = usePutProviderConnection();
  const remove = useDeleteProviderRows();
  const first = group.rows[0]!;
  const [name, setName] = useState(group.name);
  const [baseUrl, setBaseUrl] = useState(group.baseUrl ?? '');
  const [timeout, setTimeoutValue] = useState(first.timeoutS !== null ? String(first.timeoutS) : '');
  const [newKey, setNewKey] = useState('');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [enableError, setEnableError] = useState<string | null>(null);
  const [saving, setSaving] = useState<'edit' | 'key' | 'enable' | null>(null);
  const [deleting, setDeleting] = useState(false);
  const needsReason = scope.elevated;

  async function putAll(body: Omit<UpsertProviderConnectionRequest, 'expectedVersion'>) {
    for (const row of group.rows) {
      await put.mutateAsync({ service: row.service, slug: connectionSlugOf(row), body, etag: `"${row.version}"`, tenantId: scope.tenantId });
    }
  }

  function guardReason(): boolean {
    if (!needsReason) return true;
    const ok = reasonOk(reason);
    setReasonError(!ok);
    return ok;
  }

  async function saveEdit() {
    setFormError(null);
    if (!name.trim()) {
      setFormError('Enter a name.');
      return;
    }
    if (group.kind === 'self-hosted' && !/^https:\/\//i.test(baseUrl.trim())) {
      setFormError('The address must start with https://.');
      return;
    }
    const timeoutS = timeout.trim() ? Number(timeout) : null;
    if (timeoutS !== null && (!Number.isInteger(timeoutS) || timeoutS <= 0)) {
      setFormError('Enter the timeout as a whole number of seconds.');
      return;
    }
    if (!guardReason()) return;
    setSaving('edit');
    try {
      await putAll({
        name: name.trim(),
        ...(group.kind === 'self-hosted' ? { baseUrl: baseUrl.trim() } : {}),
        timeoutS,
        ...(needsReason ? { reason: reason.trim() } : {}),
      });
      toast.success(`${name.trim()} saved`);
    } catch (error) {
      setFormError(problemOfError(error, undefined).body);
      toast.error(`Couldn’t save ${group.name}`);
    } finally {
      setSaving(null);
    }
  }

  async function replaceKey() {
    setFormError(null);
    if (!newKey.trim()) {
      setFormError('Enter the new key.');
      return;
    }
    if (!guardReason()) return;
    setSaving('key');
    try {
      await putAll({ apiKey: newKey.trim(), ...(needsReason ? { reason: reason.trim() } : {}) });
      setNewKey('');
      toast.success('Key replaced');
    } catch (error) {
      toast.error(`Couldn’t replace the key: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSaving(null);
    }
  }

  async function setEnabled(enabled: boolean) {
    setEnableError(null);
    if (!guardReason()) return;
    setSaving('enable');
    try {
      await putAll({ enabled, ...(needsReason ? { reason: reason.trim() } : {}) });
      toast.success(enabled ? `${group.name} is on` : `${group.name} is off`);
    } catch (error) {
      const message =
        gatewayErrorCode(error) === 'CONNECTION_SUSPENDED'
          ? 'HOPE has suspended this endpoint, so it can’t be turned on. Only HOPE can lift the suspension.'
          : error instanceof Error
            ? error.message
            : String(error);
      setEnableError(message);
      toast.error(message);
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {group.kind === 'self-hosted' ? <RawPatientDataNotice variant="form" /> : null}

      <section className="flex flex-col gap-3">
        <h2 className="font-medium">Use this endpoint</h2>
        <span className="flex items-center gap-2">
          <Switch
            id={`${uid}-enabled`}
            checked={group.enabled && !suspended}
            disabled={suspended || saving !== null}
            aria-label="Use this endpoint"
            aria-describedby={`${uid}-enabled-help`}
            onCheckedChange={(checked) => void setEnabled(checked)}
          />
          <span className="text-sm" aria-hidden>
            {group.enabled && !suspended ? 'On' : 'Off'}
          </span>
        </span>
        <p id={`${uid}-enabled-help`} className="text-muted-foreground text-xs">
          {suspended ? 'Only HOPE can lift the suspension.' : 'Off stops every request to this endpoint. Work that used it moves to the next step of the inference order.'}
        </p>
        {enableError ? (
          <p role="alert" className="text-destructive text-sm">
            {enableError}
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-medium">Details</h2>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-name`}>Name</Label>
          <Input id={`${uid}-name`} value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-slug`}>Endpoint id</Label>
          <Input id={`${uid}-slug`} value={group.slug} readOnly className="font-mono" aria-describedby={`${uid}-slug-help`} />
          <p id={`${uid}-slug-help`} className="text-muted-foreground text-xs">
            Permanent. Rename the endpoint with its name instead.
          </p>
        </div>
        {group.kind === 'self-hosted' ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-url`}>Address</Label>
            <Input
              id={`${uid}-url`}
              type="url"
              className="font-mono"
              value={baseUrl}
              aria-describedby={`${uid}-url-help`}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
            <p id={`${uid}-url-help`} className="text-muted-foreground text-xs">
              Must start with https:// and be reachable from the internet.
            </p>
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-timeout`}>Timeout (seconds)</Label>
          <Input id={`${uid}-timeout`} inputMode="numeric" value={timeout} placeholder="60" onChange={(event) => setTimeoutValue(event.target.value)} />
        </div>
        {needsReason ? (
          <ReasonField
            id={`${uid}-reason`}
            value={reason}
            error={reasonError}
            onChange={(value) => {
              setReason(value);
              if (reasonError) setReasonError(!reasonOk(value));
            }}
          />
        ) : null}
        {formError ? (
          <p role="alert" className="text-destructive text-sm">
            {formError}
          </p>
        ) : null}
        <div>
          <Button onClick={() => void saveEdit()} disabled={saving !== null}>
            {saving === 'edit' ? <Spinner /> : null}
            Save changes
          </Button>
        </div>
      </section>

      {group.kind === 'cloud' || authModeOf(first) === 'bearer' ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-medium">API key</h2>
          <p className="text-muted-foreground text-sm">Current key: {maskedKey(group.hasKey, group.keyVersion)}</p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-key`}>New API key</Label>
            <Input
              id={`${uid}-key`}
              type="password"
              autoComplete="off"
              value={newKey}
              aria-describedby={`${uid}-key-help`}
              onChange={(event) => setNewKey(event.target.value)}
            />
            <p id={`${uid}-key-help`} className="text-muted-foreground text-xs">
              Stored encrypted and never shown again. The old key stops being used as soon as you replace it.
            </p>
          </div>
          <div>
            <Button variant="outline" onClick={() => void replaceKey()} disabled={saving !== null}>
              {saving === 'key' ? <Spinner /> : null}
              Replace key
            </Button>
          </div>
        </section>
      ) : null}

      <section className="border-destructive/40 flex flex-col gap-3 rounded-md border p-4">
        <h2 className="font-medium">Delete endpoint</h2>
        <p className="text-muted-foreground text-sm">Removes this endpoint and the models declared on it. This can’t be undone.</p>
        <div>
          <Button variant="destructive" onClick={() => setDeleting(true)}>
            Delete endpoint
          </Button>
        </div>
      </section>

      <DeleteDialog
        open={deleting}
        group={group}
        needsReason={needsReason}
        pending={remove.isPending}
        onCancel={() => setDeleting(false)}
        onConfirm={(deleteReason) =>
          remove.mutate(
            { rows: group.rows.map((row) => ({ service: row.service, slug: connectionSlugOf(row) })), tenantId: scope.tenantId, reason: deleteReason },
            {
              onSuccess: () => {
                toast.success(`${group.name} deleted`);
                setDeleting(false);
                router.push('/ai-providers');
              },
              onError: (error) => toast.error(`Couldn’t delete ${group.name}: ${error.message}`),
            },
          )
        }
      />
    </div>
  );
}

function DeleteDialog({
  open,
  group,
  needsReason,
  pending,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  group: ProviderGroup;
  needsReason: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (reason: string | undefined) => void;
}) {
  const uid = useId();
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const count = group.capabilities.length;
  const armed = typed === group.name && (!needsReason || reasonOk(reason)) && !pending;

  function change(next: boolean) {
    if (!next && !pending) {
      setTyped('');
      setReason('');
      onCancel();
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={change}>
      <AlertDialogContent className="sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {group.name}?</AlertDialogTitle>
          <AlertDialogDescription>Your endpoint · {group.typeLabel}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-4">
          <div className="bg-muted/50 flex flex-col gap-2 rounded-md p-3 text-sm">
            <p className="font-medium">What is removed</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                {count} {count === 1 ? 'capability' : 'capabilities'} ({capabilitiesText(group)}) and the address and key stored for {count === 1 ? 'it' : 'them'}.
              </li>
              <li>
                {group.modelCount !== null ? `${group.modelCount} declared ${group.modelCount === 1 ? 'model' : 'models'}` : 'Every model declared on it'}. Agents and task defaults that
                use them move to the next step of the inference order.
              </li>
            </ul>
            <p className="text-muted-foreground text-xs">This can’t be undone.</p>
          </div>
          {needsReason ? <ReasonField id={`${uid}-reason`} value={reason} error={reason.trim().length > 0 && !reasonOk(reason)} onChange={setReason} /> : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-confirm`}>
              Type <span className="font-mono">{group.name}</span> to confirm
            </Label>
            <Input id={`${uid}-confirm`} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
          </div>
        </div>
        <AlertDialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-muted-foreground text-xs" aria-live="polite">
            {armed ? '' : `Type the endpoint’s name${needsReason ? ' and a reason' : ''} to delete it`}
          </span>
          <div className="flex gap-2">
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={!armed} onClick={() => onConfirm(needsReason ? reason.trim() : undefined)}>
              {pending ? <Spinner /> : null}
              Delete
            </Button>
          </div>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
