'use client';

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { CodeEditor, validateJson } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { GatewayError } from '@/shared/api';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { ErrorState } from '@/shared/state/error-state';
import { useCreateHouseStyle, useHouseStyleContent, useUpdateHouseStyle } from '../api';
import type { CreateDnaHouseStyleRequest, DnaDepartmentOption, DnaHouseStyle, DnaHouseStyleContent, UpdateDnaHouseStyleRequest } from '../api';

/** Radix Select reserves '', so the hospital (tenant-wide) owner maps through a sentinel. */
export const TENANT_OWNER = '__tenant__';

export function departmentOptionLabel(department: DnaDepartmentOption): string {
  if (department.name && department.code) return `${department.name} (${department.code})`;
  return department.name ?? department.code ?? department.id;
}

function isOccError(error: unknown): boolean {
  return error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition);
}

/** Pretty JSON for the editor; `''` when the style carries no rules. */
function rulesToText(rules: Record<string, unknown> | null | undefined): string {
  return rules ? JSON.stringify(rules, null, 2) : '';
}

/** Order-insensitive-enough comparison: re-serialise both sides through the same formatter. */
function sameRules(text: string, original: Record<string, unknown> | null | undefined): boolean {
  if (text.trim() === '') return !original;
  try {
    return JSON.stringify(JSON.parse(text)) === JSON.stringify(original ?? null);
  } catch {
    return false;
  }
}

export type HouseStyleDrawerTarget = { kind: 'create' } | { kind: 'edit'; style: DnaHouseStyle };

export interface HouseStyleDrawerProps {
  target: HouseStyleDrawerTarget;
  departments: DnaDepartmentOption[];
  onClose: () => void;
}

/** Author or edit one house style. The decrypted content is read only when an edit opens. */
export function HouseStyleDrawer({ target, departments, onClose }: HouseStyleDrawerProps) {
  const editing = target.kind === 'edit' ? target.style : null;
  const content = useHouseStyleContent(editing?.id ?? null);

  return (
    <DetailDrawer
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title={editing ? `Edit ${editing.name}` : 'New house style'}
    >
      {!editing ? (
        <HouseStyleForm key="create" departments={departments} onClose={onClose} />
      ) : content.isPending ? (
        <div className="flex flex-col gap-4" aria-hidden>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : content.error || !content.data ? (
        <ErrorState error={content.error} onRetry={() => void content.refetch()} />
      ) : (
        <HouseStyleForm
          // A reload lands a new ETag, which remounts the form on the latest values.
          key={`${editing.id}-${content.data.etag ?? ''}`}
          departments={departments}
          existing={content.data.data}
          etag={content.data.etag ?? `"${content.data.data.version}"`}
          onReload={() => void content.refetch()}
          onClose={onClose}
        />
      )}
    </DetailDrawer>
  );
}

function HouseStyleForm({
  departments,
  existing,
  etag,
  onReload,
  onClose,
}: {
  departments: DnaDepartmentOption[];
  existing?: DnaHouseStyleContent;
  etag?: string;
  onReload?: () => void;
  onClose: () => void;
}) {
  const uid = useId();
  const create = useCreateHouseStyle();
  const update = useUpdateHouseStyle();
  const [owner, setOwner] = useState('');
  const [name, setName] = useState(existing?.name ?? '');
  const [styleText, setStyleText] = useState(existing?.styleText ?? '');
  const [rulesText, setRulesText] = useState(rulesToText(existing?.redactionRules));

  const pending = create.isPending || update.isPending;
  const error = update.error ?? create.error;
  const rulesCheck = rulesText.trim() === '' ? null : validateJson(rulesText);
  const rulesInvalid = rulesCheck !== null && !rulesCheck.ok;
  const nameValid = name.trim().length > 0;

  const patch: UpdateDnaHouseStyleRequest = {};
  if (existing) {
    if (name.trim() !== existing.name) patch.name = name.trim();
    if (styleText !== (existing.styleText ?? '')) patch.styleText = styleText === '' ? null : styleText;
    if (!rulesInvalid && !sameRules(rulesText, existing.redactionRules)) {
      patch.redactionRules = rulesText.trim() === '' ? null : (JSON.parse(rulesText) as Record<string, unknown>);
    }
  }
  const dirty = existing ? Object.keys(patch).length > 0 : true;
  const canSave = nameValid && !rulesInvalid && !pending && dirty && (existing ? true : owner !== '');

  function handleSave() {
    if (!canSave) return;
    if (existing && etag) {
      update.mutate(
        { id: existing.id, patch, etag },
        {
          onSuccess: () => {
            toast.success('House style saved');
            onClose();
          },
          onError: (err) => {
            if (!isOccError(err)) toast.error(err instanceof GatewayError ? err.message : 'Could not save the house style.');
          },
        },
      );
      return;
    }
    const body: CreateDnaHouseStyleRequest = {
      scope: owner === TENANT_OWNER ? 'TENANT' : 'DEPARTMENT',
      ...(owner === TENANT_OWNER ? {} : { departmentId: owner }),
      name: name.trim(),
      ...(styleText !== '' ? { styleText } : {}),
      ...(rulesText.trim() !== '' ? { redactionRules: JSON.parse(rulesText) as Record<string, unknown> } : {}),
    };
    create.mutate(body, {
      onSuccess: () => {
        toast.success('House style created — activate it to put it to work');
        onClose();
      },
      onError: (err) => toast.error(err instanceof GatewayError ? err.message : 'Could not create the house style.'),
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <OccConflictAlert
        error={error}
        onReload={() => {
          update.reset();
          onReload?.();
        }}
      />
      {existing ? (
        <p className="text-muted-foreground text-sm">
          Owner:{' '}
          {existing.scope === 'TENANT'
            ? 'Hospital (tenant-wide)'
            : (departments.find((d) => d.id === existing.departmentId)?.name ?? existing.departmentId)}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-owner`}>Owner</Label>
          <Select value={owner} onValueChange={setOwner}>
            <SelectTrigger id={`${uid}-owner`} className="w-full">
              <SelectValue placeholder="Choose the hospital or a department" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={TENANT_OWNER}>Hospital (tenant-wide)</SelectItem>
              {departments.map((department) => (
                <SelectItem key={department.id} value={department.id}>
                  {departmentOptionLabel(department)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">A new style starts inactive. Activate it from the list once it is ready.</p>
        </div>
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${uid}-name`}>
          Name
          <span aria-hidden className="text-destructive">
            {' '}
            *
          </span>
        </Label>
        <Input id={`${uid}-name`} value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${uid}-text`}>Style text</Label>
        <Textarea id={`${uid}-text`} value={styleText} onChange={(event) => setStyleText(event.target.value)} className="min-h-40" />
        <p className="text-muted-foreground text-xs">Injected into note generation. Stored encrypted and shown only in this editor.</p>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">Redaction rules</p>
        <CodeEditor aria-label="Redaction rules" value={rulesText} onChange={setRulesText} language="json" className="min-h-48" />
        {rulesInvalid ? (
          <p role="alert" className="text-destructive text-sm">
            Redaction rules are not valid JSON{rulesCheck && !rulesCheck.ok ? `: ${rulesCheck.message}` : ''}
          </p>
        ) : (
          <p className="text-muted-foreground text-xs">
            Optional. A JSON object shaped <span className="font-mono">{'{ "rules": [{ id, type, match, pattern, replacement?, note? }] }'}</span>;
            the server validates it on save.
          </p>
        )}
      </div>
      <div className="mt-auto flex items-center justify-end gap-2 border-t pt-3">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" disabled={!canSave} onClick={handleSave}>
          {pending ? <Spinner /> : null}
          Save
        </Button>
      </div>
    </div>
  );
}
