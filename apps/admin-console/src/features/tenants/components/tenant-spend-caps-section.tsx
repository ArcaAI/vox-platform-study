'use client';

import { IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { capabilityOf, capLabel, SpendCapTable } from '@/shared/ai-platform/spend-cap-list';
import { DEFAULT_NOTIFY_AT_PCT, SPEND_CAP_SERVICES, type ProviderSpendCap } from '@/shared/ai-platform/spend-caps';
import { useProviderDirectory, type ProviderEntry } from '@/shared/ai-platform/use-provider-directory';
import { GatewayError } from '@/shared/api';
import { useSession } from '@/shared/auth';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { ErrorState } from '@/shared/state/error-state';
import { useCreateSpendCap, useDeleteSpendCap, useTenantSpendCaps, useUpdateSpendCap } from '../api/hooks';

/** "250" → 250_000_000 micros; null for anything that is not an amount above zero. */
export function microsOfAmount(text: string): number | null {
  const value = Number(text.trim());
  if (!text.trim() || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 1_000_000);
}

/** "80, 100" → [80, 100]; null unless every entry is a whole percent 1–100 and there are 1–5 distinct ones. */
export function percentsOf(text: string): number[] | null {
  const parts = text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 5) return null;
  const values = parts.map(Number);
  if (values.some((value) => !Number.isInteger(value) || value < 1 || value > 100)) return null;
  const unique = [...new Set(values)].sort((a, b) => a - b);
  return unique.length === values.length ? unique : null;
}

function amountText(micros: number): string {
  return String(micros / 1_000_000);
}

/** The platform's built-in providers for one capability, one option per provider id. */
function providersFor(entries: readonly ProviderEntry[], service: string): { provider: string; name: string }[] {
  const builtIn = entries.filter((entry) => entry.kind === 'built-in' && entry.service === service);
  const ids = [...new Set(builtIn.map((entry) => entry.provider))];
  return ids.map((provider) => ({
    provider,
    name: (builtIn.find((entry) => entry.provider === provider && entry.slug === provider) ?? builtIn.find((entry) => entry.provider === provider))!.name,
  }));
}

function SpendCapDialog({
  tenantId,
  cap,
  entries,
  open,
  onOpenChange,
  onReload,
}: {
  tenantId: string;
  /** null = a new cap. */
  cap: ProviderSpendCap | null;
  entries: readonly ProviderEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReload: () => void;
}) {
  const uid = useId();
  const create = useCreateSpendCap(tenantId);
  const update = useUpdateSpendCap(tenantId);
  const [service, setService] = useState<string>(cap?.service ?? '');
  const [provider, setProvider] = useState<string>(cap?.provider ?? '');
  const [connectionId, setConnectionId] = useState<string>(cap?.connectionId ?? '');
  const [amount, setAmount] = useState(cap ? amountText(cap.monthlyCapMicros) : '');
  const [notify, setNotify] = useState((cap?.notifyAtPct ?? DEFAULT_NOTIFY_AT_PCT).join(', '));
  const [enabled, setEnabled] = useState(cap ? cap.resourceStatus !== 'DISABLED' : true);

  const providers = useMemo(() => providersFor(entries, service), [entries, service]);
  const connections = entries.filter((entry) => entry.kind === 'built-in' && entry.service === service && entry.provider === provider);
  const micros = microsOfAmount(amount);
  const percents = percentsOf(notify);
  const amountError = amount.trim() && micros === null ? 'Enter an amount above zero.' : null;
  const notifyError = percents === null ? 'Use whole percents from 1 to 100, separated by commas.' : null;
  const targetMissing = !cap && (!service || !provider);
  const pending = create.isPending || update.isPending;
  const conflict = update.error instanceof GatewayError && update.error.isVersionConflict;
  const title = cap ? `Edit the cap on ${capLabel(cap, entries)}` : 'Add a monthly spend cap';

  function submit() {
    if (micros === null || percents === null || targetMissing) return;
    const done = (message: string) => {
      toast.success(message);
      onOpenChange(false);
    };
    const fail = (error: Error) => {
      if (!(error instanceof GatewayError && error.isVersionConflict)) toast.error(error.message);
    };
    if (cap) {
      update.mutate(
        { capId: cap.id, body: { monthlyCapMicros: micros, notifyAtPct: percents, resourceStatus: enabled ? 'ENABLED' : 'DISABLED' }, version: cap.version },
        { onSuccess: () => done('The spend cap is saved.'), onError: fail },
      );
    } else {
      create.mutate(
        { service, provider, connectionId: connectionId || null, monthlyCapMicros: micros, notifyAtPct: percents },
        { onSuccess: () => done('The spend cap is added.'), onError: fail },
      );
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Counts only what this tenant spends on the platform’s own providers. When the cap is reached, requests move to the next model in the inference order. Calls on the tenant’s
            own keys never count.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {conflict ? (
            <OccConflictAlert
              error={update.error}
              onReload={() => {
                update.reset();
                onReload();
              }}
            />
          ) : null}
          {cap ? null : (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${uid}-service`}>Capability</Label>
                <NativeSelect
                  id={`${uid}-service`}
                  value={service}
                  onChange={(event) => {
                    setService(event.target.value);
                    setProvider('');
                    setConnectionId('');
                  }}
                >
                  <NativeSelectOption value="">Choose a capability</NativeSelectOption>
                  {SPEND_CAP_SERVICES.map((value) => (
                    <NativeSelectOption key={value} value={value}>
                      {capabilityOf(value)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${uid}-provider`}>Provider</Label>
                <NativeSelect
                  id={`${uid}-provider`}
                  value={provider}
                  disabled={!service}
                  onChange={(event) => {
                    setProvider(event.target.value);
                    setConnectionId('');
                  }}
                >
                  <NativeSelectOption value="">{service && providers.length === 0 ? 'No platform provider serves this capability' : 'Choose a provider'}</NativeSelectOption>
                  {providers.map((option) => (
                    <NativeSelectOption key={option.provider} value={option.provider}>
                      {option.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${uid}-connection`}>Connection</Label>
                <NativeSelect id={`${uid}-connection`} value={connectionId} disabled={!provider} onChange={(event) => setConnectionId(event.target.value)}>
                  <NativeSelectOption value="">All platform connections of this provider</NativeSelectOption>
                  {connections.map((entry) => (
                    <NativeSelectOption key={entry.id} value={entry.id}>
                      {entry.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            </>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-amount`}>Monthly cap (USD)</Label>
            <Input
              id={`${uid}-amount`}
              inputMode="decimal"
              placeholder="250"
              value={amount}
              aria-invalid={amountError ? true : undefined}
              aria-describedby={`${uid}-amount-help`}
              onChange={(event) => setAmount(event.target.value)}
            />
            <p id={`${uid}-amount-help`} className={amountError ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}>
              {amountError ?? 'What the tenant is charged, per calendar month (UTC).'}
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-notify`}>Notify at (%)</Label>
            <Input
              id={`${uid}-notify`}
              value={notify}
              aria-invalid={notifyError ? true : undefined}
              aria-describedby={`${uid}-notify-help`}
              onChange={(event) => setNotify(event.target.value)}
            />
            <p id={`${uid}-notify-help`} className={notifyError ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}>
              {notifyError ?? 'The tenant’s admins get one notice per threshold each month.'}
            </p>
          </div>
          {cap ? (
            <div className="flex items-center gap-2">
              <Switch id={`${uid}-enabled`} checked={enabled} onCheckedChange={setEnabled} />
              <Label htmlFor={`${uid}-enabled`}>Cap is on</Label>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button type="button" onClick={submit} disabled={pending || conflict || micros === null || percents === null || targetMissing}>
            {pending ? <Spinner /> : null}
            {cap ? 'Save cap' : 'Add cap'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * TASK-1188 C-4 / H2 — a tenant's monthly spend caps on the platform's providers, with this month's spend against
 * each. A platform admin adds, edits, switches off and deletes them (the gateway refuses anyone else); everyone else
 * who can open this screen reads them.
 */
export function TenantSpendCapsSection({ tenantId }: { tenantId: string }) {
  const session = useSession();
  const canManage = session.data?.effectiveIsElevated ?? false;
  const caps = useTenantSpendCaps(tenantId);
  const directory = useProviderDirectory(SYSTEM_TENANT_ID);
  const remove = useDeleteSpendCap(tenantId);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ProviderSpendCap | null>(null);
  const rows = caps.data ?? [];
  const editing = rows.find((cap) => cap.id === editingId) ?? null;

  return (
    <section aria-label="Spend caps" data-slot="tenant-spend-caps">
      <Card className="gap-4">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-1">
            <CardTitle className="text-sm">Spend caps</CardTitle>
            <CardDescription>Monthly limits on what this tenant spends on the platform’s own providers.</CardDescription>
          </div>
          {canManage ? (
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              <IconPlus aria-hidden />
              Add spend cap
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          {caps.isPending ? (
            <div role="status" aria-label="Loading spend caps" className="flex flex-col gap-2">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-full" />
            </div>
          ) : caps.isError ? (
            <ErrorState title="Spend caps could not load" error={caps.error} onRetry={() => void caps.refetch()} />
          ) : rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">No spend cap. This tenant’s platform spend is limited only by its plan.</p>
          ) : (
            <SpendCapTable
              caps={rows}
              entries={directory.entries}
              actions={
                canManage
                  ? (cap) => (
                      <span className="flex justify-end gap-1">
                        <Button variant="ghost" size="icon-sm" aria-label={`Edit the cap on ${capLabel(cap, directory.entries)}`} onClick={() => setEditingId(cap.id)}>
                          <IconPencil aria-hidden />
                        </Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`Delete the cap on ${capLabel(cap, directory.entries)}`} onClick={() => setDeleting(cap)}>
                          <IconTrash aria-hidden />
                        </Button>
                      </span>
                    )
                  : undefined
              }
            />
          )}
        </CardContent>
      </Card>
      {adding ? <SpendCapDialog tenantId={tenantId} cap={null} entries={directory.entries} open onOpenChange={setAdding} onReload={() => void caps.refetch()} /> : null}
      {editing ? (
        <SpendCapDialog
          key={`${editing.id}:${editing.version}`}
          tenantId={tenantId}
          cap={editing}
          entries={directory.entries}
          open
          onOpenChange={(next) => !next && setEditingId(null)}
          onReload={() => void caps.refetch()}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={deleting ? `Delete the cap on ${capLabel(deleting, directory.entries)}?` : 'Delete the cap?'}
        description="The tenant can then spend on this provider without a monthly limit. You can add a cap again at any time."
        confirmLabel="Delete cap"
        destructive
        isPending={remove.isPending}
        onConfirm={() => {
          if (!deleting) return;
          remove.mutate(deleting.id, {
            onSuccess: () => {
              toast.success('The spend cap is deleted.');
              setDeleting(null);
            },
            onError: (error) => toast.error(error.message),
          });
        }}
      />
    </section>
  );
}
