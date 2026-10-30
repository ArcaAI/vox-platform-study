'use client';

import { useState } from 'react';
import { IconCheck, IconPencil, IconPlus, IconSparkles, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardHeader } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { formatRelativeTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useActivateHouseStyle, useDeleteHouseStyle, useHouseStyleDepartments, useHouseStyles } from '../api';
import type { DnaDepartmentOption, DnaHouseStyle } from '../api';
import { departmentOptionLabel, HouseStyleDrawer, type HouseStyleDrawerTarget } from './house-style-drawer';

function etagOf(style: DnaHouseStyle): string {
  return `"${style.version}"`;
}

interface Owner {
  key: string;
  heading: string;
  styles: DnaHouseStyle[];
}

function HouseStylesSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden>
      {Array.from({ length: 3 }, (_, index) => (
        <Skeleton key={index} className="h-28 w-full" />
      ))}
    </div>
  );
}

/**
 * TASK-1102 (AC-8, AC-13) — the ONE editor for house styles: the hospital (TENANT) style and each
 * department's style. The list carries metadata only; the text and redaction rules are decrypted
 * only when an editor opens. Other screens link here instead of editing (rule 13).
 */
export function HouseStylesTab() {
  const styles = useHouseStyles();
  const departments = useHouseStyleDepartments();
  const activate = useActivateHouseStyle();
  const remove = useDeleteHouseStyle();
  const [drawer, setDrawer] = useState<HouseStyleDrawerTarget | null>(null);
  const [deleting, setDeleting] = useState<DnaHouseStyle | null>(null);

  if (styles.isPending) return <HouseStylesSkeleton />;
  if (styles.error || !styles.data)
    return <ErrorState title="Couldn’t load the house styles" error={styles.error} onRetry={() => void styles.refetch()} />;

  const departmentOptions: DnaDepartmentOption[] = departments.data ?? [];
  const rows = styles.data;
  const owners: Owner[] = [
    { key: 'tenant', heading: 'Hospital style', styles: rows.filter((row) => row.scope === 'TENANT') },
    ...departmentOptions.map((department) => ({
      key: department.id,
      heading: departmentOptionLabel(department),
      styles: rows.filter((row) => row.scope === 'DEPARTMENT' && row.departmentId === department.id),
    })),
  ];
  // A style whose department is no longer listed (disabled, say) still gets a section.
  for (const orphan of rows.filter((row) => row.scope === 'DEPARTMENT' && !departmentOptions.some((d) => d.id === row.departmentId))) {
    const existing = owners.find((owner) => owner.key === orphan.departmentId);
    if (existing) existing.styles.push(orphan);
    else owners.push({ key: orphan.departmentId ?? orphan.id, heading: `Department ${orphan.departmentId}`, styles: [orphan] });
  }

  function handleActivate(style: DnaHouseStyle) {
    activate.mutate(
      { id: style.id, etag: etagOf(style) },
      {
        onSuccess: () => toast.success(`${style.name} is now active`),
        onError: (error) => {
          if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) {
            toast.error('This style was changed by someone else. The list has been refreshed — try again.');
            void styles.refetch();
          } else toast.error(error instanceof GatewayError ? error.message : 'Could not activate the house style.');
        },
      },
    );
  }

  function handleDelete() {
    if (!deleting) return;
    const target = deleting;
    remove.mutate(
      { id: target.id, etag: etagOf(target) },
      {
        onSuccess: () => {
          toast.success(`${target.name} deleted`);
          setDeleting(null);
        },
        onError: (error) => {
          setDeleting(null);
          if (error instanceof GatewayError && error.isVersionConflict) void styles.refetch();
          toast.error(error instanceof GatewayError ? error.message : 'Could not delete the house style.');
        },
      },
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-muted-foreground max-w-prose text-sm">
          Which writing style shapes a note: the doctor’s own profile wins, then the department style, then the hospital style. DNA must also be
          switched on in the workflow for any of them to apply.
        </p>
        <Button onClick={() => setDrawer({ kind: 'create' })}>
          <IconPlus aria-hidden />
          New house style
        </Button>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={IconSparkles}
          title="No house styles yet"
          description="Create a hospital style, or one per department, to give every doctor without a profile of their own a consistent voice."
          action={
            <Button onClick={() => setDrawer({ kind: 'create' })}>
              <IconPlus aria-hidden />
              New house style
            </Button>
          }
        />
      ) : (
        owners.map((owner) => (
          <Card key={owner.key}>
            <CardHeader>
              <h3 className="text-sm font-medium">{owner.heading}</h3>
            </CardHeader>
            <CardContent>
              {owner.styles.length === 0 ? (
                <p className="text-muted-foreground text-sm">No house style yet.</p>
              ) : (
                <ul className="flex flex-col divide-y">
                  {owner.styles.map((style) => (
                    <li key={style.id} className="flex flex-wrap items-center gap-2 py-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{style.name}</span>
                      <Badge variant={style.isActive ? 'default' : 'outline'}>{style.isActive ? 'Active' : 'Inactive'}</Badge>
                      {style.hasRedactionRules ? <Badge variant="secondary">Redaction rules</Badge> : null}
                      <span className="text-muted-foreground text-xs">Updated {formatRelativeTime(style.updatedAt)}</span>
                      {!style.isActive ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={activate.isPending}
                          aria-label={`Activate ${style.name}`}
                          onClick={() => handleActivate(style)}
                        >
                          <IconCheck aria-hidden />
                          Activate
                        </Button>
                      ) : null}
                      <Button size="icon-sm" variant="ghost" aria-label={`Edit ${style.name}`} onClick={() => setDrawer({ kind: 'edit', style })}>
                        <IconPencil aria-hidden />
                      </Button>
                      <Button size="icon-sm" variant="ghost" aria-label={`Delete ${style.name}`} onClick={() => setDeleting(style)}>
                        <IconTrash aria-hidden />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        ))
      )}

      {drawer ? (
        <HouseStyleDrawer
          key={drawer.kind === 'edit' ? drawer.style.id : 'create'}
          target={drawer}
          departments={departmentOptions}
          onClose={() => setDrawer(null)}
        />
      ) : null}

      {deleting ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleting(null)}
          title={`Delete ${deleting.name}?`}
          description={
            deleting.isActive
              ? 'This is the active style of its owner. Doctors without a profile of their own fall back to the next tier once it is gone.'
              : 'The style is removed from the list. It can be recreated, but its text cannot be recovered.'
          }
          confirmLabel="Delete"
          destructive
          isPending={remove.isPending}
          onConfirm={handleDelete}
        />
      ) : null}
    </div>
  );
}
