'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { IconPlus, IconShieldCheck, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { type ColumnDef, VirtualizedDataGrid } from '@arcaai/ui';
import { Alert, AlertDescription } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { useSession } from '@/shared/auth';
import { departmentLabel, SYSTEM_TENANT_ID, useDepartmentCatalog, useRoleOptions, useTenantCatalog, useTenantNames } from '@/shared/catalog';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { NameWithId } from '@/shared/data/name-with-id';
import { formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { useAssignRole, useRemoveRole, useUserRoles } from '../api/hooks';
import type { UserRoleAssignment } from '../api/types';

/** Embedded detail-tab grids: no personalization, client-side only (rule #2). */
const EMBEDDED_GRID_FEATURES = {
  columnReorder: false,
  columnResize: false,
  columnPinning: false,
  columnVisibility: false,
  rowSelection: false,
  globalSearch: false,
  facetedFilters: false,
  sorting: true,
} as const;

/** The seeded DEPARTMENT_ADMIN role (TASK-1102): administers the departments in `scopeOverrides.departmentIds`. */
const DEPARTMENT_ADMIN_ROLE_NAME = 'DEPARTMENT_ADMIN';

function roleLabel(assignment: UserRoleAssignment): string {
  return assignment.roleName ?? assignment.roleId;
}

/**
 * Role-assignment dialog: the role and tenant scope come from the shared
 * catalogs (id → name), so assignment is a pick-by-name flow. A caller that
 * cannot list roles/tenants (e.g. a tenant admin) gets an empty catalog — the
 * field falls back to the free-text id input so the flow never dead-ends.
 */
function AssignRoleDialog({ userId, open, onOpenChange }: { userId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const assignRole = useAssignRole();
  const roles = useRoleOptions();
  const tenantCatalog = useTenantCatalog();
  const [roleId, setRoleId] = useState('');
  const [tenantChoice, setTenantChoice] = useState(SYSTEM_TENANT_ID);
  const [tenantText, setTenantText] = useState('');
  const [departmentIds, setDepartmentIds] = useState<string[]>([]);
  const departmentCatalog = useDepartmentCatalog();
  const session = useSession();

  const roleFallback = roles.isError || (!roles.isLoading && roles.options.length === 0);
  const tenants = tenantCatalog.data ?? [];
  const tenantFallback = tenantCatalog.isError || (!tenantCatalog.isLoading && tenants.length === 0);
  const isDepartmentAdmin = roles.options.find((option) => option.value === roleId)?.label === DEPARTMENT_ADMIN_ROLE_NAME;
  const effectiveTenantId = tenantFallback ? tenantText.trim() : tenantChoice;
  const tenantScoped = effectiveTenantId !== '' && effectiveTenantId !== SYSTEM_TENANT_ID;
  const departments = departmentCatalog.data ?? [];
  // The department catalog is read for the session's WORKING tenant (the BFF proxy sends one
  // X-Tenant-Id per session), so it only describes the target tenant when the two are the same.
  const workingTenantId = session.data ? (session.data.effectiveTenantId ?? null) : undefined;
  const targetTenantName = tenants.find((tenant) => tenant.id === effectiveTenantId)?.name || effectiveTenantId;
  const catalogMismatch = tenantScoped && workingTenantId !== undefined && workingTenantId !== effectiveTenantId;
  // A DEPARTMENT_ADMIN assignment is meaningless without the departments it administers, and the
  // gateway refuses `departmentIds` on a global assignment.
  const departmentAdminBlocker = !isDepartmentAdmin
    ? null
    : !tenantScoped
      ? 'Choose a tenant — a department scope cannot be global.'
      : departmentIds.length === 0
        ? catalogMismatch
        ? `Switch the working tenant to ${targetTenantName} to choose its departments.`
        : 'Choose at least one department.'
        : null;

  function toggleDepartment(id: string, checked: boolean) {
    setDepartmentIds((current) => (checked ? [...current, id] : current.filter((entry) => entry !== id)));
  }

  function changeTenant(next: string) {
    setTenantChoice(next);
    setDepartmentIds([]);
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      setDepartmentIds([]);
      setRoleId('');
      setTenantChoice(SYSTEM_TENANT_ID);
      setTenantText('');
      assignRole.reset();
    }
    onOpenChange(next);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const role = roleId.trim();
    if (!role) return;
    if (departmentAdminBlocker) return;
    const tenantId = tenantFallback ? tenantText.trim() : tenantChoice;
    assignRole.mutate(
      {
        id: userId,
        body: {
          roleId: role,
          ...(tenantId ? { tenantId } : {}),
          ...(isDepartmentAdmin ? { scopeOverrides: { departmentIds } } : {}),
        },
      },
      {
        onSuccess: () => {
          toast.success('Role assigned');
          handleOpenChange(false);
        },
        onError: (error) => {
          // A 400 here is an invalid department id: keep the dialog open and say so next to the field.
          if (!(isDepartmentAdmin && error instanceof GatewayError && error.status === 400)) {
            toast.error(error instanceof GatewayError ? error.message : 'Could not assign the role.');
          }
        },
      },
    );
  }

  const departmentAdminError =
    isDepartmentAdmin && assignRole.error instanceof GatewayError && assignRole.error.status === 400 ? assignRole.error.message : null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Assign role</DialogTitle>
          <DialogDescription>
            Grants the role&apos;s permissions to this user. Pick a role and, optionally, a tenant to scope it to.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="assign-role-id">
              Role{' '}
              <span aria-hidden className="text-destructive">
                *
              </span>
            </Label>
            {roleFallback ? (
              <Input
                id="assign-role-id"
                value={roleId}
                onChange={(event) => setRoleId(event.target.value)}
                autoComplete="off"
                className="font-mono"
                required
              />
            ) : (
              <Select value={roleId} onValueChange={setRoleId}>
                <SelectTrigger id="assign-role-id" className="w-full">
                  <SelectValue placeholder="Select a role" />
                </SelectTrigger>
                <SelectContent>
                  {roles.options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="assign-role-tenant-id">Tenant</Label>
            {tenantFallback ? (
              <>
                <Input
                  id="assign-role-tenant-id"
                  value={tenantText}
                  onChange={(event) => {
                    setTenantText(event.target.value);
                    setDepartmentIds([]);
                  }}
                  autoComplete="off"
                  className="font-mono"
                />
                <p className="text-muted-foreground text-xs">Leave empty for a global (cross-tenant) assignment.</p>
              </>
            ) : (
              <Select value={tenantChoice} onValueChange={changeTenant}>
                <SelectTrigger id="assign-role-tenant-id" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {tenants.map((tenant) => (
                    <SelectItem key={tenant.id} value={tenant.id}>
                      {tenant.name || tenant.key || tenant.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {isDepartmentAdmin ? (
            <fieldset className="flex flex-col gap-2" aria-describedby="assign-role-departments-hint">
              <legend className="mb-1 text-sm font-medium">
                Departments administered{' '}
                <span aria-hidden className="text-destructive">
                  *
                </span>
              </legend>
              {departmentCatalog.isLoading ? (
                <div className="flex flex-col gap-2" aria-hidden>
                  <Skeleton className="h-5 w-48" />
                  <Skeleton className="h-5 w-40" />
                </div>
              ) : catalogMismatch ? (
                <p className="text-muted-foreground text-sm">
                  Switch the working tenant to {targetTenantName} to choose its departments.
                </p>
              ) : departments.length === 0 ? (
                <p className="text-muted-foreground text-sm">This tenant has no departments to administer yet.</p>
              ) : (
                <ul className="flex max-h-48 flex-col gap-2 overflow-y-auto rounded-md border p-3">
                  {departments.map((department) => (
                    <li key={department.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`assign-role-dept-${department.id}`}
                        checked={departmentIds.includes(department.id)}
                        onCheckedChange={(checked) => toggleDepartment(department.id, checked === true)}
                      />
                      <Label htmlFor={`assign-role-dept-${department.id}`} className="font-normal">
                        {departmentLabel(department)}
                      </Label>
                    </li>
                  ))}
                </ul>
              )}
              <p id="assign-role-departments-hint" className="text-muted-foreground text-xs">
                Departments of the working tenant. The role only manages these departments’ bindings, house style and workflow set.
              </p>
              {departmentAdminBlocker && !catalogMismatch ? <p className="text-muted-foreground text-sm">{departmentAdminBlocker}</p> : null}
              {departmentAdminError ? (
                <Alert variant="destructive">
                  <AlertDescription>{departmentAdminError}</AlertDescription>
                </Alert>
              ) : null}
            </fieldset>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!roleId.trim() || assignRole.isPending || departmentAdminBlocker !== null}>
              {assignRole.isPending ? <Spinner /> : null}
              Assign
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Frame 20.1 roles tab: assignment list + assign/remove. */
export function UserRolesTab({ id }: { id: string }) {
  const { data, isLoading, error, refetch } = useUserRoles(id);
  const removeRole = useRemoveRole();
  const tenantNames = useTenantNames();
  const departmentCatalog = useDepartmentCatalog();
  const [assignOpen, setAssignOpen] = useState(false);
  const [removal, setRemoval] = useState<UserRoleAssignment | null>(null);
  const rows = data?.data ?? [];

  function handleRemove() {
    if (!removal) return;
    removeRole.mutate(
      { id, assignmentId: removal.id },
      {
        onSuccess: () => {
          toast.success('Role removed');
          setRemoval(null);
        },
        onError: (mutationError) => toast.error(mutationError instanceof GatewayError ? mutationError.message : 'Could not remove the role.'),
      },
    );
  }

  const departmentNames = useMemo(
    () => new Map((departmentCatalog.data ?? []).map((department) => [department.id, department.name || department.code || department.id])),
    [departmentCatalog.data],
  );

  const columns = useMemo<ColumnDef<UserRoleAssignment>[]>(
    () => [
      {
        id: 'role',
        header: 'Role',
        enableSorting: false,
        meta: { label: 'Role' },
        size: 240,
        minSize: 160,
        cell: ({ row }) => {
          const administered = row.original.scopeOverrides?.departmentIds ?? [];
          return (
            <div className="flex flex-col gap-0.5">
              <NameWithId name={row.original.roleName} id={row.original.roleId} />
              {administered.length > 0 ? (
                <span className="text-muted-foreground text-xs">
                  Administers: {administered.map((id) => departmentNames.get(id) ?? id).join(', ')}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        id: 'scope',
        header: 'Scope',
        enableSorting: false,
        meta: { label: 'Scope' },
        size: 220,
        cell: ({ row }) =>
          !row.original.tenantId || row.original.tenantId === SYSTEM_TENANT_ID ? (
            <Badge variant="outline">Global</Badge>
          ) : (
            <NameWithId name={tenantNames.get(row.original.tenantId)} id={row.original.tenantId} />
          ),
      },
      {
        accessorKey: 'createdAt',
        header: 'Assigned',
        meta: { label: 'Assigned' },
        size: 200,
        cell: ({ row }) => <span className="text-muted-foreground">{formatDateTime(row.original.createdAt)}</span>,
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        meta: { label: 'Actions' },
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 56,
        minSize: 56,
        cell: ({ row }) => (
          <div className="flex w-full justify-end">
            <Button variant="ghost" size="icon-sm" aria-label={`Remove role ${roleLabel(row.original)}`} onClick={() => setRemoval(row.original)}>
              <IconTrash aria-hidden />
            </Button>
          </div>
        ),
      },
    ],
    [tenantNames, departmentNames],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-end">
        <Button variant="outline" onClick={() => setAssignOpen(true)}>
          <IconPlus aria-hidden />
          Assign role
        </Button>
      </div>
      <VirtualizedDataGrid<UserRoleAssignment>
        aria-label="Role assignments"
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        features={EMBEDDED_GRID_FEATURES}
        height={320}
        isLoading={isLoading}
        error={error}
        onRetry={() => refetch()}
        emptyState={<EmptyState icon={IconShieldCheck} title="No roles assigned" description="Assign a role to grant this user permissions." />}
      />
      <AssignRoleDialog userId={id} open={assignOpen} onOpenChange={setAssignOpen} />
      {removal ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setRemoval(null)}
          title={`Remove ${roleLabel(removal)}?`}
          description="The user loses this role's permissions immediately."
          confirmLabel="Remove"
          destructive
          isPending={removeRole.isPending}
          onConfirm={handleRemove}
        />
      ) : null}
    </div>
  );
}
