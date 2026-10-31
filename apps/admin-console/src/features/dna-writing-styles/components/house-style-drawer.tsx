'use client';

import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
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

/** The rules are optional: an empty editor is valid, not "Invalid JSON". */
function validateOptionalRules(text: string) {
  return text.trim() === '' ? ({ ok: true } as const) : validateJson(text);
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

function CancelButton({ onClose }: { onClose: () => void }) {
  return (
    <Button type="button" variant="outline" size="sm" onClick={onClose}>
      Cancel
    </Button>
  );
}

/**
 * Author or edit one house style. The decrypted content is read only when an edit opens.
 *
 * The drawer (and its pinned footer) stays mounted across the loading → form transition; the form's
 * Save / Cancel are portalled into the footer slot because their state lives in the form.
 */
export function HouseStyleDrawer({ target, departments, onClose }: HouseStyleDrawerProps) {
  const editing = target.kind === 'edit' ? target.style : null;
  const content = useHouseStyleContent(editing?.id ?? null);
  const [footerEl, setFooterEl] = useState<HTMLElement | null>(null);
  const cancelOnly = footerEl ? createPortal(<CancelButton onClose={onClose} />, footerEl) : null;

  return (
    <DetailDrawer
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title={editing ? `Edit ${editing.name}` : 'New house style'}
      footer={<div ref={setFooterEl} className="flex w-full items-center justify-end gap-2" />}
    >
      {!editing ? (
        <HouseStyleForm key="create" footerEl={footerEl} departments={departments} onClose={onClose} />
      ) : content.isPending ? (
        <>
          {cancelOnly}
          <div className="flex flex-col gap-4" aria-hidden>
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        </>
      ) : content.error || !content.data ? (
        <>
          {cancelOnly}
          <ErrorState error={content.error} onRetry={() => void content.refetch()} />
        </>
      ) : (
        <HouseStyleForm
          // A reload lands a new ETag, which remounts the form on the latest values.
          key={`${editing.id}-${content.data.etag ?? ''}`}
          footerEl={footerEl}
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
  footerEl,
  departments,
  existing,
  etag,
  onReload,
  onClose,
}: {
  footerEl: HTMLElement | null;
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

  const disabledReason = pending
    ? null
    : !nameValid
      ? 'Enter a name to save.'
      : rulesInvalid
        ? 'Fix the redaction rules JSON to save.'
        : !existing && owner === ''
          ? 'Choose an owner to save.'
          : !dirty
            ? 'No changes to save.'
            : null;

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

  const footer = (
    <>
      {disabledReason ? <span className="text-muted-foreground text-xs">{disabledReason}</span> : null}
      <CancelButton onClose={onClose} />
      <Button type="button" size="sm" disabled={!canSave} onClick={handleSave}>
        {pending ? <Spinner /> : null}
        Save
      </Button>
    </>
  );

  return (
    <div className="flex flex-col gap-4">
      {footerEl ? createPortal(footer, footerEl) : null}
      <div className="flex flex-col gap-4">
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
            <Label htmlFor={`${uid}-owner`}>
              Owner
              <span aria-hidden className="text-destructive">
                {' '}
                *
              </span>
            </Label>
            <Select value={owner} onValueChange={setOwner}>
              <SelectTrigger id={`${uid}-owner`} className="w-full" aria-required="true">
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
          <Input id={`${uid}-name`} value={name} maxLength={200} required aria-required="true" onChange={(event) => setName(event.target.value)} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-text`}>Style text</Label>
          <Textarea id={`${uid}-text`} value={styleText} onChange={(event) => setStyleText(event.target.value)} className="min-h-40" />
          <p className="text-muted-foreground text-xs">Injected into note generation. Stored encrypted and shown only in this editor.</p>
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">Redaction rules</p>
          <CodeEditor
            aria-label="Redaction rules"
            value={rulesText}
            onChange={setRulesText}
            language="json"
            validate={validateOptionalRules}
            className="min-h-48"
          />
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
      </div>
    </div>
  );
}
