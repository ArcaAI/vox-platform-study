'use client';

/**
 * Create / edit a service account. Scopes come from `GET admin/service-accounts/scopes`
 * (the `svc:*` vocabulary — never the tenant API-key `admin:*` one). Home tenant is
 * fixed at create: the working tenant, or SYSTEM for a platform account that may act
 * on the listed allowed tenants.
 */

import { useId, useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { GatewayError } from '@/shared/api';
import { DIALOG_SIZE_CLASS } from '@/shared/dialog/dialog-size';
import { useCreateServiceAccount, useServiceAccountScopes, useUpdateServiceAccount } from '../api/hooks';
import type { ServiceAccount, ServiceAccountScope, ServiceAccountSecret } from '../api/types';

export const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function splitList(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function ScopeChecklist({ scopes, selected, onToggle }: { scopes: ServiceAccountScope[]; selected: string[]; onToggle: (scope: string, checked: boolean) => void }) {
  const uid = useId();
  const groups = useMemo(() => {
    const byCategory = new Map<string, ServiceAccountScope[]>();
    for (const entry of scopes) byCategory.set(entry.category, [...(byCategory.get(entry.category) ?? []), entry]);
    return [...byCategory.entries()];
  }, [scopes]);
  return (
    <div className="flex max-h-64 flex-col gap-3 overflow-y-auto rounded-md border p-3">
      {groups.map(([category, entries]) => (
        <fieldset key={category} className="flex flex-col gap-2">
          <legend className="text-muted-foreground pb-1 text-xs font-medium">{category}</legend>
          {entries.map(({ scope, description }) => {
            const id = `${uid}-${scope}`;
            return (
              <div key={scope} className="flex items-start gap-2">
                <Checkbox id={id} checked={selected.includes(scope)} onCheckedChange={(checked) => onToggle(scope, checked === true)} />
                <div className="flex min-w-0 flex-col">
                  <Label htmlFor={id} className="font-mono text-xs font-normal">
                    {scope}
                  </Label>
                  <p className="text-muted-foreground text-xs">{description}</p>
                </div>
              </div>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

export function ServiceAccountFormDialog({
  initial,
  onOpenChange,
  onCreated,
}: {
  /** null = create mode; otherwise the row being edited plus the ETag from its read. */
  initial: { account: ServiceAccount; etag: string } | null;
  onOpenChange: (open: boolean) => void;
  onCreated?: (result: ServiceAccountSecret) => void;
}) {
  const uid = useId();
  const isEdit = initial !== null;
  const source = initial?.account;
  const scopesQuery = useServiceAccountScopes();
  const [displayName, setDisplayName] = useState(source?.displayName ?? '');
  const [description, setDescription] = useState(source?.description ?? '');
  const [scopes, setScopes] = useState<string[]>(source?.scopes ?? []);
  const [home, setHome] = useState<'working' | 'platform'>(source?.tenantId === SYSTEM_TENANT_ID ? 'platform' : 'working');
  const [allowedTenants, setAllowedTenants] = useState((source?.allowedTenantIds ?? []).join(', '));
  const [allowedIps, setAllowedIps] = useState((source?.allowedIps ?? []).join(', '));
  const [ttl, setTtl] = useState(String(source?.tokenTtlSeconds ?? 900));
  const [superAdmin, setSuperAdmin] = useState(source?.superAdmin ?? false);
  const createMutation = useCreateServiceAccount();
  const updateMutation = useUpdateServiceAccount();
  const isPending = createMutation.isPending || updateMutation.isPending;

  const isPlatform = isEdit ? source?.tenantId === SYSTEM_TENANT_ID : home === 'platform';
  const tenantIds = splitList(allowedTenants);
  const badTenant = tenantIds.find((id) => !UUID.test(id));
  const ttlNumber = Number(ttl);
  const ttlInvalid = !Number.isInteger(ttlNumber) || ttlNumber < 60 || ttlNumber > 3600;
  const nameMissing = displayName.trim() === '';
  const valid = !nameMissing && scopes.length > 0 && !ttlInvalid && !badTenant;

  function toggleScope(scope: string, checked: boolean) {
    setScopes((current) => (checked ? [...current, scope] : current.filter((entry) => entry !== scope)));
  }

  function onError(error: unknown) {
    if (error instanceof GatewayError && error.isVersionConflict) {
      toast.error('This account changed since you opened it. Close and reopen to edit the latest version.');
      return;
    }
    toast.error(error instanceof Error ? error.message : 'Request failed');
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) return;
    const ips = splitList(allowedIps);
    const common = {
      displayName: displayName.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      scopes,
      ...(isPlatform && tenantIds.length ? { allowedTenantIds: tenantIds } : {}),
      ...(ips.length ? { allowedIps: ips } : {}),
      ...(superAdmin ? { superAdmin: true } : {}),
      tokenTtlSeconds: ttlNumber,
    };
    if (initial) {
      updateMutation.mutate(
        {
          id: initial.account.id,
          etag: initial.etag,
          // An edit must be able to CLEAR a list or drop super admin, so send them explicitly.
          body: { ...common, allowedIps: ips, superAdmin, ...(isPlatform ? { allowedTenantIds: tenantIds } : {}) },
        },
        {
          onSuccess: () => {
            toast.success('Service account updated');
            onOpenChange(false);
          },
          onError,
        },
      );
      return;
    }
    createMutation.mutate(
      { ...common, ...(home === 'platform' ? { tenantId: SYSTEM_TENANT_ID } : {}) },
      {
        onSuccess: (result) => {
          toast.success('Service account created');
          onCreated?.(result);
        },
        onError,
      },
    );
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className={DIALOG_SIZE_CLASS.lg}>
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Edit service account' : 'Create service account'}</DialogTitle>
          <DialogDescription>
            A machine identity with a client ID and secret, exchanged for a short-lived <code className="font-mono">X-Service-Account-Token</code>.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${uid}-name`}>Display name *</Label>
              <Input id={`${uid}-name`} value={displayName} maxLength={200} onChange={(event) => setDisplayName(event.target.value)} required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${uid}-description`}>Description</Label>
              <Textarea id={`${uid}-description`} value={description} maxLength={500} className="resize-none" onChange={(event) => setDescription(event.target.value)} />
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium" id={`${uid}-scopes`}>
                Scopes * <span className="text-muted-foreground font-normal">({scopes.length} selected)</span>
              </span>
              {scopesQuery.data ? (
                <ScopeChecklist scopes={scopesQuery.data} selected={scopes} onToggle={toggleScope} />
              ) : (
                <div className="flex flex-col gap-2 rounded-md border p-3">
                  {Array.from({ length: 4 }, (_, index) => (
                    <Skeleton key={index} className="h-5 w-full" />
                  ))}
                </div>
              )}
            </div>
            {isEdit ? (
              <p className="text-muted-foreground text-xs">
                Home tenant: <span className="font-mono">{isPlatform ? 'SYSTEM (platform account)' : source?.tenantId}</span> &mdash; fixed at creation.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-medium">Home tenant</span>
                <RadioGroup value={home} onValueChange={(value) => setHome(value as 'working' | 'platform')} aria-label="Home tenant" className="gap-2">
                  <div className="flex items-start gap-2">
                    <RadioGroupItem id={`${uid}-working`} value="working" className="mt-0.5" />
                    <Label htmlFor={`${uid}-working`} className="flex flex-col items-start gap-0.5 font-normal">
                      Working tenant
                      <span className="text-muted-foreground text-xs">Bound to the tenant selected in the switcher (SYSTEM when none is).</span>
                    </Label>
                  </div>
                  <div className="flex items-start gap-2">
                    <RadioGroupItem id={`${uid}-platform`} value="platform" className="mt-0.5" />
                    <Label htmlFor={`${uid}-platform`} className="flex flex-col items-start gap-0.5 font-normal">
                      Platform account (SYSTEM)
                      <span className="text-muted-foreground text-xs">May act on the allowed tenants below via its token exchange.</span>
                    </Label>
                  </div>
                </RadioGroup>
              </div>
            )}
            {isPlatform ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${uid}-tenants`}>Allowed tenant IDs</Label>
                <Input
                  id={`${uid}-tenants`}
                  value={allowedTenants}
                  className="font-mono"
                  placeholder="uuid, uuid"
                  aria-invalid={badTenant ? true : undefined}
                  aria-describedby={`${uid}-tenants-help`}
                  onChange={(event) => setAllowedTenants(event.target.value)}
                />
                <p id={`${uid}-tenants-help`} className={badTenant ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
                  {badTenant ? `Not a tenant id: ${badTenant}` : 'Comma-separated. The working tenants this platform account may act on.'}
                </p>
              </div>
            ) : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${uid}-ips`}>Allowed IPs</Label>
              <Input
                id={`${uid}-ips`}
                value={allowedIps}
                className="font-mono"
                placeholder="Any source IP"
                aria-describedby={`${uid}-ips-help`}
                onChange={(event) => setAllowedIps(event.target.value)}
              />
              <p id={`${uid}-ips-help`} className="text-muted-foreground text-xs">
                Comma-separated. Leave empty to allow any source IP.
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${uid}-ttl`}>Token TTL (seconds) *</Label>
              <Input
                id={`${uid}-ttl`}
                type="number"
                min={60}
                max={3600}
                value={ttl}
                aria-invalid={ttlInvalid ? true : undefined}
                aria-describedby={`${uid}-ttl-help`}
                onChange={(event) => setTtl(event.target.value)}
              />
              <p id={`${uid}-ttl-help`} className={ttlInvalid ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
                {ttlInvalid ? 'Must be a whole number between 60 and 3600.' : 'Lifetime of each exchanged token, 60–3600 seconds.'}
              </p>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col gap-0.5">
                <Label htmlFor={`${uid}-super`}>Super admin</Label>
                <p className="text-muted-foreground text-xs">Grants this machine SUPER_ADMIN. Never implied — leave off unless required.</p>
              </div>
              <Switch id={`${uid}-super`} checked={superAdmin} onCheckedChange={setSuperAdmin} />
            </div>
          </div>
          <DialogFooter className="shrink-0">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || isPending}>
              {isPending ? <Spinner /> : null}
              {isEdit ? 'Save' : 'Create'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
