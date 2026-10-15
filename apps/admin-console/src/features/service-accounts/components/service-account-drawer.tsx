'use client';

import type { ReactNode } from 'react';
import { IconKey, IconPencil, IconRefresh } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { CopyButton } from '@/shared/copy-button';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { formatDateTime, formatRelativeTime } from '@/shared/format';
import { ErrorState } from '@/shared/state/error-state';
import { useServiceAccount } from '../api/hooks';
import type { ServiceAccount } from '../api/types';
import { SYSTEM_TENANT_ID } from './service-account-form-dialog';
import { formatTtl } from './format-ttl';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-muted-foreground text-xs font-medium">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

function List({ values, empty }: { values: string[] | null | undefined; empty: string }) {
  if (!values?.length) return <span className="text-muted-foreground">{empty}</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {values.map((value) => (
        <Badge key={value} variant="outline" className="font-mono text-xs">
          {value}
        </Badge>
      ))}
    </span>
  );
}

/** Record detail for one service account. Never shows credential material. */
export function ServiceAccountDrawer({
  id,
  onOpenChange,
  onEdit,
  onRotate,
  onRevoke,
}: {
  id: string | null;
  onOpenChange: (open: boolean) => void;
  onEdit: (account: ServiceAccount, etag: string) => void;
  onRotate: (account: ServiceAccount) => void;
  onRevoke: (account: ServiceAccount) => void;
}) {
  const { data, isLoading, error, refetch } = useServiceAccount(id);
  const account = data?.data;

  return (
    <DetailDrawer
      open={id !== null}
      onOpenChange={onOpenChange}
      title={account?.displayName ?? <Skeleton className="h-5 w-48" />}
      badges={
        account ? (
          <>
            {account.tenantId === SYSTEM_TENANT_ID ? <Badge variant="secondary">Platform</Badge> : null}
            {account.superAdmin ? <Badge variant="destructive">Super admin</Badge> : null}
            {account.rotationOverlapActive ? <Badge variant="outline">Rotation overlap</Badge> : null}
          </>
        ) : null
      }
      meta={account ? <span className="font-mono">{account.clientId}</span> : null}
      footer={
        account ? (
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => onEdit(account, data?.etag ?? `"${account.version}"`)}>
              <IconPencil aria-hidden />
              Edit
            </Button>
            <Button variant="outline" onClick={() => onRotate(account)}>
              <IconRefresh aria-hidden />
              Rotate secret
            </Button>
            <Button variant="destructive" onClick={() => onRevoke(account)}>
              <IconKey aria-hidden />
              Revoke
            </Button>
          </div>
        ) : null
      }
    >
      {error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : isLoading || !account ? (
        <div className="flex flex-col gap-4">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
      ) : (
        <dl className="grid gap-4 sm:grid-cols-2">
          <Field label="Client ID">
            <span className="flex items-center gap-1">
              <code className="font-mono break-all">{account.clientId}</code>
              <CopyButton value={account.clientId} label="Copy client ID" />
            </span>
          </Field>
          <Field label="Home tenant">
            <span className="font-mono text-xs">{account.tenantId === SYSTEM_TENANT_ID ? 'SYSTEM' : account.tenantId}</span>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Description">{account.description || <span className="text-muted-foreground">&mdash;</span>}</Field>
          </div>
          <div className="sm:col-span-2">
            <Field label={`Scopes (${account.scopes.length})`}>
              <List values={account.scopes} empty="None" />
            </Field>
          </div>
          {account.tenantId === SYSTEM_TENANT_ID ? (
            <div className="sm:col-span-2">
              <Field label="Allowed tenants">
                <List values={account.allowedTenantIds} empty="None" />
              </Field>
            </div>
          ) : null}
          <Field label="Allowed IPs">
            <List values={account.allowedIps} empty="Any" />
          </Field>
          <Field label="Token TTL">{formatTtl(account.tokenTtlSeconds)}</Field>
          <Field label="Last used">{account.lastUsedAt ? formatRelativeTime(account.lastUsedAt) : 'Never'}</Field>
          <Field label="Secret rotated">{account.rotatedAt ? formatDateTime(account.rotatedAt) : 'Never'}</Field>
          {account.previousCredentialExpiresAt ? (
            <Field label="Previous secret expires">{formatDateTime(account.previousCredentialExpiresAt)}</Field>
          ) : null}
          <Field label="Vault path">
            <code className="font-mono text-xs break-all">{account.credentialsRef}</code>
          </Field>
          <Field label="Created">{formatDateTime(account.createdAt)}</Field>
        </dl>
      )}
    </DetailDrawer>
  );
}
