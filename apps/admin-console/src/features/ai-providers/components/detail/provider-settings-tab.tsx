'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { publishScopeLabel } from '@/shared/ai-platform/publish-scope';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import { formatNumber } from '@/shared/format';
import { deleteProviderConnection, putProviderConnection, testProviderConnection } from '../../api/client';
import { providerConnectionKeys } from '../../api/keys';
import type { ProviderConnection, UpsertProviderConnectionRequest } from '../../api/types';
import { capabilityLabel, maskedKey, type ProviderGroup } from '../../model/provider-catalogue';
import { baseUrlProblem } from '../../model/register-provider';
import { ReasonConfirmDialog } from '../shared/reason-confirm-dialog';
import { ConnectionAvailabilityDialog } from './connection-availability-dialog';

const CEILINGS = [
  ['maxConcurrent', 'Max concurrent'],
  ['rpmLimit', 'Requests / min'],
  ['tpmLimit', 'Tokens / min'],
  ['timeoutS', 'Timeout (s)'],
] as const;

type Ceiling = (typeof CEILINGS)[number][0];

function text(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

function number(value: string): number | null {
  const parsed = Number(value.trim());
  return value.trim() && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
}

function etagOf(row: ProviderConnection): string | null {
  return row.version > 0 ? `"${row.version}"` : null;
}

export interface ProviderSettingsTabProps {
  group: ProviderGroup;
  tenantId: string;
  /** Attempts in the last 24 h, for the impact lines; `undefined` while unknown. */
  attempts24h?: number;
}

/** The Settings tab of a built-in provider (boards `AIProviders-Detail-Settings`, `AIProviders-Confirms`). */
export function ProviderSettingsTab({ group, tenantId, attempts24h }: ProviderSettingsTabProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const first = group.rows[0]!;
  const [name, setName] = useState(group.name);
  const [baseUrl, setBaseUrl] = useState(group.baseUrl ?? '');
  const [ceilings, setCeilings] = useState<Record<Ceiling, string>>({
    maxConcurrent: text(first.maxConcurrent),
    rpmLimit: text(first.rpmLimit),
    tpmLimit: text(first.tpmLimit),
    timeoutS: text(first.timeoutS),
  });
  const [saving, setSaving] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState<ProviderConnection | null>(null);
  const ids = { name: useId(), slug: useId(), baseUrl: useId() };

  const urlProblem = group.kind === 'self-hosted' && baseUrl !== (group.baseUrl ?? '') ? baseUrlProblem(baseUrl) : null;
  const dirty =
    name !== group.name ||
    baseUrl !== (group.baseUrl ?? '') ||
    CEILINGS.some(([field]) => ceilings[field] !== text(first[field]));

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: providerConnectionKeys.tenant(tenantId) });
  }

  async function putAll(body: Omit<UpsertProviderConnectionRequest, 'expectedVersion'>) {
    for (const row of group.rows) await putProviderConnection(row.service, group.slug, body, etagOf(row), tenantId);
    refresh();
  }

  async function save() {
    setSaving(true);
    try {
      const body: Omit<UpsertProviderConnectionRequest, 'expectedVersion'> = {
        name: name.trim() || null,
        maxConcurrent: number(ceilings.maxConcurrent),
        rpmLimit: number(ceilings.rpmLimit),
        tpmLimit: number(ceilings.tpmLimit),
        timeoutS: number(ceilings.timeoutS),
      };
      if (baseUrl !== (group.baseUrl ?? '')) body.baseUrl = baseUrl.trim() || null;
      await putAll(body);
      toast.success(`${name || group.name} is saved.`);
    } catch (error) {
      toast.error(`Couldn’t save. ${error instanceof Error ? error.message : ''}`);
    } finally {
      setSaving(false);
    }
  }

  async function setEnabled(enabled: boolean) {
    setBusy(true);
    try {
      await putAll({ enabled });
      toast.success(enabled ? `${group.name} is serving requests.` : `${group.name} is off.`);
      setConfirmOff(false);
    } catch (error) {
      toast.error(`Couldn’t change ${group.name}. ${error instanceof Error ? error.message : ''}`);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      for (const row of group.rows) await deleteProviderConnection(row.service, group.slug, tenantId);
      refresh();
      toast.success(`${group.name} was deleted.`);
      router.push('/ai-providers');
    } catch (error) {
      toast.error(`Couldn’t delete ${group.name}. ${error instanceof Error ? error.message : ''}`);
      setBusy(false);
    }
  }

  const attemptsLine = attempts24h !== undefined ? `${formatNumber(attempts24h)} attempts in the last 24 h go elsewhere or fail.` : 'Its requests go elsewhere or fail.';

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">General</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.name}>Name</Label>
                <Input id={ids.name} value={name} onChange={(event) => setName(event.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.slug}>Slug</Label>
                <Input id={ids.slug} value={group.slug} readOnly className="font-mono" aria-describedby={`${ids.slug}-help`} />
                <p id={`${ids.slug}-help`} className="text-muted-foreground text-xs">
                  Can’t change after registration.
                </p>
              </div>
            </div>
            {group.kind === 'self-hosted' || group.baseUrl ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.baseUrl}>Base URL</Label>
                <Input id={ids.baseUrl} value={baseUrl} aria-invalid={urlProblem ? true : undefined} onChange={(event) => setBaseUrl(event.target.value)} />
                <p className={urlProblem ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>{urlProblem ?? 'A changed address takes effect on the next request.'}</p>
              </div>
            ) : null}
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">Capabilities</span>
              <span className="text-sm">{group.capabilities.map(capabilityLabel).join(', ')}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">API key</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col">
              <span className="font-mono text-sm">{maskedKey(group.hasKey, group.keyVersion)}</span>
              <span className="text-muted-foreground text-xs">Keys are write-only. Rotating replaces the key after a test passes.</span>
            </div>
            <Button variant="outline" onClick={() => setRotating(true)}>
              Rotate key…
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Advanced</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <p className="text-muted-foreground text-xs">Ceilings. Leave blank for no limit.</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {CEILINGS.map(([field, label]) => (
                <div key={field} className="flex flex-col gap-1.5">
                  <Label htmlFor={`settings-${field}`}>{label}</Label>
                  <Input id={`settings-${field}`} inputMode="numeric" placeholder="No limit" value={ceilings[field]} onChange={(event) => setCeilings((current) => ({ ...current, [field]: event.target.value }))} />
                </div>
              ))}
            </div>
            <p className="text-muted-foreground text-xs">Retries are set per path, live or batch, in Task defaults.</p>
          </CardContent>
        </Card>

        <div className="flex items-center justify-end gap-2">
          <span className="text-muted-foreground mr-auto text-xs">Changes are audited</span>
          <Button
            variant="outline"
            disabled={!dirty || saving}
            onClick={() => {
              setName(group.name);
              setBaseUrl(group.baseUrl ?? '');
              setCeilings({ maxConcurrent: text(first.maxConcurrent), rpmLimit: text(first.rpmLimit), tpmLimit: text(first.tpmLimit), timeoutS: text(first.timeoutS) });
            }}
          >
            Discard
          </Button>
          <Button disabled={!dirty || saving || urlProblem !== null} onClick={() => void save()}>
            {saving ? <Spinner /> : null}
            Save changes
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-4">
        {tenantId === SYSTEM_TENANT_ID ? (
          // TASK-1188 C-3 — a platform connection's publish list. Platform tier only: the API refuses a working tenant.
          <Card data-slot="provider-publishing">
            <CardHeader>
              <CardTitle className="text-sm">Published to</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <p className="text-muted-foreground text-xs">Choose which tenants can see and use its built-in models. A tenant outside the list never sees them.</p>
              {group.rows
                .filter((row) => row.id)
                .map((row) => (
                  <div key={row.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-col">
                      <span className="text-sm">{capabilityLabel(row.service)}</span>
                      {row.limitedToTenants !== undefined ? (
                        <span className="text-muted-foreground text-xs">{row.limitedToTenants.length === 0 ? 'Every tenant' : publishScopeLabel(row.limitedToTenants)}</span>
                      ) : null}
                    </span>
                    <Button variant="outline" size="sm" aria-label={`Change who ${capabilityLabel(row.service)} is published to`} onClick={() => setPublishing(row)}>
                      Change…
                    </Button>
                  </div>
                ))}
            </CardContent>
          </Card>
        ) : null}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Provider on</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Switch id="provider-enabled" checked={group.enabled} disabled={busy} onCheckedChange={(checked) => (checked ? void setEnabled(true) : setConfirmOff(true))} />
              <Label htmlFor="provider-enabled">Serving requests</Label>
            </div>
            <p className="text-muted-foreground text-xs">Off: HOPE sends it no requests. Agents that selected its models use their fallbacks.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Delete provider</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <p className="text-muted-foreground text-xs">Removes {group.name} and its settings for every capability. This can’t be undone.</p>
            <Button variant="destructive" className="w-fit" onClick={() => setConfirmDelete(true)}>
              Delete provider…
            </Button>
          </CardContent>
        </Card>
      </div>

      <ReasonConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title={`Turn off ${group.name}?`}
        subtitle={`Built-in provider · ${group.typeLabel}`}
        impactTitle="What stops"
        impact={[attemptsLine, 'Agents that selected its models use their fallbacks, then the task defaults.', 'Tenants see the provider as Off.']}
        impactNote="Registered models stay. Turn it back on any time."
        requireReason={false}
        confirmLabel="Turn off"
        disabledHint=""
        destructive
        pending={busy}
        onConfirm={() => void setEnabled(false)}
      />
      <ReasonConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${group.name}?`}
        subtitle="Built-in provider · This can’t be undone"
        impactTitle="What is removed"
        impact={[
          `${group.name} and its stored key, for ${group.rows.length} ${group.rows.length === 1 ? 'capability' : 'capabilities'} (${group.capabilities.map(capabilityLabel).join(', ')}).`,
          ...(attempts24h !== undefined ? [`It served ${formatNumber(attempts24h)} attempts in the last 24 h.`] : []),
          'Agents that selected its models use their fallbacks from the next request.',
        ]}
        requireReason={false}
        typeToConfirm={group.slug}
        confirmLabel="Delete provider"
        disabledHint="Type the slug to delete"
        destructive
        pending={busy}
        onConfirm={() => void remove()}
      />
      <ConnectionAvailabilityDialog connection={publishing} providerName={group.name} open={publishing !== null} onOpenChange={(next) => !next && setPublishing(null)} />
      <RotateKeyDialog group={group} tenantId={tenantId} open={rotating} onOpenChange={setRotating} onRotated={refresh} attempts24h={attempts24h} />
    </div>
  );
}

function RotateKeyDialog({
  group,
  tenantId,
  open,
  onOpenChange,
  onRotated,
  attempts24h,
}: {
  group: ProviderGroup;
  tenantId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRotated: () => void;
  attempts24h?: number;
}) {
  const keyId = useId();
  const testId = useId();
  const [key, setKey] = useState('');
  const [testFirst, setTestFirst] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function rotate() {
    setBusy(true);
    setFailure(null);
    try {
      if (testFirst) {
        const first = group.rows[0]!;
        const result = await testProviderConnection(first.service, group.slug, { apiKey: key }, tenantId);
        if (!result.ok) {
          setFailure(`The new key didn’t pass: ${result.message}. The old key is still in use.`);
          setBusy(false);
          return;
        }
      }
      for (const row of group.rows) await putProviderConnection(row.service, group.slug, { apiKey: key }, row.version > 0 ? `"${row.version}"` : null, tenantId);
      onRotated();
      toast.success(`The key of ${group.name} is rotated.`);
      setKey('');
      onOpenChange(false);
    } catch (error) {
      setFailure(`Couldn’t rotate the key. ${error instanceof Error ? error.message : ''}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setKey('');
          setFailure(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rotate the API key for {group.name}?</DialogTitle>
          <DialogDescription>
            Built-in provider · current key <span className="font-mono">{maskedKey(group.hasKey, group.keyVersion)}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={keyId}>New API key</Label>
            <Input id={keyId} type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
            <p className="text-muted-foreground text-xs">
              If it works, it replaces the old key at once.{attempts24h !== undefined ? ` ${formatNumber(attempts24h)} attempts in the last 24 h used this key.` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id={testId} checked={testFirst} onCheckedChange={(checked) => setTestFirst(checked === true)} />
            <Label htmlFor={testId}>Test the new key before saving</Label>
          </div>
          {failure ? (
            <p role="alert" className="text-destructive text-sm">
              {failure}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button disabled={!key || busy} onClick={() => void rotate()}>
            {busy ? <Spinner /> : null}
            {testFirst ? 'Test and rotate' : 'Rotate'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
