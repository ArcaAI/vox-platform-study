'use client';

import { useState } from 'react';
import { IconPlus, IconRobot } from '@tabler/icons-react';
import { toast } from 'sonner';
import { VirtualizedDataGrid, type ColumnDef } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { formatDateTime, formatNumber, formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useRevokeServiceAccount, useRotateServiceAccount, useServiceAccounts } from '../api/hooks';
import type { ServiceAccount, ServiceAccountSecret } from '../api/types';
import { ClientSecretDialog, type ClientSecretResult } from './client-secret-dialog';
import { formatTtl } from './format-ttl';
import { ServiceAccountDrawer } from './service-account-drawer';
import { ServiceAccountFormDialog, SYSTEM_TENANT_ID } from './service-account-form-dialog';

/** Pins the row identity so it stays in view while the other columns scroll sideways (TASK-1142 AC-6). */
const KEY_COLUMN_PINNING = { start: ['displayName'] };

const MAX_SCOPE_BADGES = 2;

function toSecret(result: ServiceAccountSecret, mode: ClientSecretResult['mode']): ClientSecretResult {
  return { clientId: result.clientId, clientSecret: result.clientSecret, displayName: result.displayName, mode };
}

/**
 * Service accounts (/service-accounts, tier 10-19) — the platform-issued machine
 * identities behind `X-Service-Account-Token`. Every write is SUPER_ADMIN-only at
 * the gateway (`ServiceAccountService.assertMayIssue`); the tier layout already
 * 404s the screen for everyone else. The secret from create/rotate is shown once.
 */
export function ServiceAccountsScreen() {
  const { data, isLoading, isFetching, error, refetch } = useServiceAccounts();
  const rows = data ?? [];
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<{ account: ServiceAccount; etag: string } | null>(null);
  const [rotateTarget, setRotateTarget] = useState<ServiceAccount | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ServiceAccount | null>(null);
  // One-time secret: cleared on close, unrecoverable by design.
  const [secret, setSecret] = useState<ClientSecretResult | null>(null);
  const rotateMutation = useRotateServiceAccount();
  const revokeMutation = useRevokeServiceAccount();

  function confirmRotate() {
    if (!rotateTarget) return;
    rotateMutation.mutate(rotateTarget.id, {
      onSuccess: (result) => {
        toast.success('Client secret rotated');
        setRotateTarget(null);
        setSecret(toSecret(result, 'rotated'));
      },
      onError: (mutationError) => toast.error(mutationError.message),
    });
  }

  function confirmRevoke() {
    if (!revokeTarget) return;
    revokeMutation.mutate(revokeTarget.id, {
      onSuccess: () => {
        toast.success('Service account revoked');
        setRevokeTarget(null);
        setDetailId(null);
      },
      onError: (mutationError) => toast.error(mutationError.message),
    });
  }

  const columns: ColumnDef<ServiceAccount>[] = [
    {
      accessorKey: 'displayName',
      header: 'Name',
      cell: ({ row }) => (
        <Button
          variant="link"
          className="h-auto truncate p-0 font-medium"
          aria-label={`Open ${row.original.displayName}`}
          onClick={() => setDetailId(row.original.id)}
        >
          {row.original.displayName}
        </Button>
      ),
      size: 210,
    },
    {
      accessorKey: 'clientId',
      header: 'Client ID',
      cell: ({ row }) => <span className="font-mono text-xs">{row.original.clientId}</span>,
      size: 200,
    },
    {
      id: 'kind',
      header: 'Kind',
      cell: ({ row }) => (
        <span className="flex items-center gap-1">
          {row.original.tenantId === SYSTEM_TENANT_ID ? <Badge variant="secondary">Platform</Badge> : <Badge variant="outline">Tenant</Badge>}
          {row.original.superAdmin ? <Badge variant="destructive">Super admin</Badge> : null}
        </span>
      ),
      size: 170,
    },
    {
      id: 'scopes',
      header: 'Scopes',
      cell: ({ row }) => (
        <span className="flex items-center gap-1">
          {row.original.scopes.slice(0, MAX_SCOPE_BADGES).map((scope) => (
            <Badge key={scope} variant="outline" className="font-mono text-xs">
              {scope}
            </Badge>
          ))}
          {row.original.scopes.length > MAX_SCOPE_BADGES ? (
            <span className="text-muted-foreground text-xs">+{row.original.scopes.length - MAX_SCOPE_BADGES}</span>
          ) : null}
        </span>
      ),
      size: 300,
    },
    {
      id: 'ttl',
      header: 'Token TTL',
      cell: ({ row }) => <span>{formatTtl(row.original.tokenTtlSeconds)}</span>,
      size: 110,
    },
    {
      id: 'lastUsed',
      header: 'Last used',
      cell: ({ row }) => <span className="text-muted-foreground">{row.original.lastUsedAt ? formatRelativeTime(row.original.lastUsedAt) : 'Never'}</span>,
      size: 130,
    },
    {
      accessorKey: 'createdAt',
      header: 'Created',
      cell: ({ row }) => <span className="text-muted-foreground">{formatDateTime(row.original.createdAt, 'date')}</span>,
      size: 130,
    },
  ];

  return (
    <>
      <ScreenTemplate
        contentMode="fill"
        header={
          <PageHeader
            title="Service accounts"
            meta={
              <>
                {data ? <span>{formatNumber(rows.length)} {rows.length === 1 ? 'account' : 'accounts'}</span> : <Skeleton className="h-4 w-20" />}
                <span aria-hidden>&middot;</span>
                <span>machine identities for X-Service-Account-Token &middot; secret shown once</span>
              </>
            }
            actions={
              <Button onClick={() => setCreateOpen(true)}>
                <IconPlus aria-hidden />
                Create service account
              </Button>
            }
          />
        }
        footer={
          <StatusFooter
            start={<span>{isFetching && !isLoading ? 'Refreshing' : 'Up to date'}</span>}
            end={
              <span aria-hidden className="font-mono">
                GET /admin/service-accounts
              </span>
            }
          />
        }
      >
        {error ? (
          <ErrorState error={error} onRetry={() => refetch()} />
        ) : (
          <VirtualizedDataGrid<ServiceAccount>
            aria-label="Service accounts"
            defaultPinning={KEY_COLUMN_PINNING}
            columns={columns}
            data={rows}
            isLoading={isLoading}
            getRowId={(row) => row.id}
            toolbar={false}
            features={{
              globalSearch: false,
              facetedFilters: false,
              sorting: false,
              rowSelection: false,
              columnReorder: false,
              columnResize: false,
              columnPinning: true,
              columnVisibility: false,
            }}
            emptyState={
              <EmptyState
                icon={IconRobot}
                title="No service accounts yet"
                description="Create one to let a server call HOPE with a client ID and secret instead of a person's credentials."
                action={
                  <Button onClick={() => setCreateOpen(true)}>
                    <IconPlus aria-hidden />
                    Create service account
                  </Button>
                }
              />
            }
          />
        )}
      </ScreenTemplate>
      {createOpen ? (
        <ServiceAccountFormDialog
          initial={null}
          onOpenChange={setCreateOpen}
          onCreated={(result) => {
            setCreateOpen(false);
            setSecret(toSecret(result, 'created'));
          }}
        />
      ) : null}
      {editTarget ? (
        <ServiceAccountFormDialog
          key={editTarget.account.id}
          initial={editTarget}
          onOpenChange={(open) => {
            if (!open) setEditTarget(null);
          }}
        />
      ) : null}
      <ServiceAccountDrawer
        id={detailId}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
        onEdit={(account, etag) => setEditTarget({ account, etag })}
        onRotate={setRotateTarget}
        onRevoke={setRevokeTarget}
      />
      <ClientSecretDialog result={secret} onClose={() => setSecret(null)} />
      <ConfirmDialog
        open={rotateTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRotateTarget(null);
        }}
        title={`Rotate the secret for ${rotateTarget?.displayName ?? 'this account'}?`}
        description="A new client secret is issued and shown once. The old secret keeps exchanging for a short overlap window, then stops — update every consumer before then."
        confirmLabel="Rotate secret"
        isPending={rotateMutation.isPending}
        onConfirm={confirmRotate}
      />
      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title={`Revoke ${revokeTarget?.displayName ?? 'this account'}?`}
        description="The account is disabled and every live token stops working on the next request. This cannot be undone."
        confirmLabel="Revoke account"
        destructive
        isPending={revokeMutation.isPending}
        onConfirm={confirmRevoke}
      />
    </>
  );
}
