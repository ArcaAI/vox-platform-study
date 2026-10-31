'use client';

/**
 * TASK-1102 — the clinician's personalization controls above the note actions:
 *
 *  - the DEPARTMENT of the consultation (OD-11): changeable while it is OPEN (PATCH, If-Match), read-only
 *    from then on (`DEPARTMENT_FIXED_AT_OPEN`);
 *  - the document TEMPLATE picker (OD-5): the allowed set grouped by tier, the sticky choice, and "Use the
 *    default". The choice is reported to the screen, which sends it as `documentTemplateSlug` on
 *    `summary/async`; this panel never writes it;
 *  - PROVENANCE chips: which template tier/way supplied the note's template, and which writing-style
 *    profile applied (booleans and ids only; the style text never leaves the gateway).
 *
 * The chips are an always-visible one-line summary; the department and template controls sit behind a
 * "Change" disclosure, collapsed by default, so the case note above keeps a usable height.
 */

import { useId, useState } from 'react';
import { IconAdjustmentsHorizontal, IconFileText, IconPencil } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { GatewayError } from '@/shared/api';
import {
  personalizationErrorCode,
  useChangeConsultationDepartment,
  useConsultationDetail,
  useConsultationTemplate,
  useConsultationWritingStyle,
  useSelectableTemplates,
  type ConsultationDocumentTemplate,
  type ConsultationWritingStyle,
  type PersonalizationTier,
  type PersonalizationVia,
  type SelectableTemplate,
  type SelectableTemplateTier,
} from '../../api';
import { normalizeScribeStatus } from '../../api/types';
import type { DepartmentOption } from './consultations-column';

const AUTO = '__auto__';
const DEFAULT = '__default__';

const TIER_GROUPS: ReadonlyArray<{ tier: SelectableTemplateTier; label: string }> = [
  { tier: 'department', label: 'Department' },
  { tier: 'tenant', label: 'Hospital' },
  { tier: 'catalog', label: 'Other available' },
  { tier: 'default', label: 'Built-in default' },
];

const FROM_LABELS: Record<PersonalizationTier, string> = {
  explicit: 'Chosen for this consultation',
  doctor: 'Your template',
  department: 'Department',
  tenant: 'Hospital',
  default: 'Built-in default',
  none: 'None',
};

const VIA_LABELS: Record<PersonalizationVia, string> = {
  choice: 'choice',
  binding: 'binding',
  workflow: 'workflow',
  'tenant-default': 'hospital default',
  builtin: 'built-in',
  profile: 'profile',
};

export interface NotePersonalizationPanelProps {
  consultationId: string | null;
  /** The consultation's status; the department is changeable only while OPEN. */
  status: string | undefined;
  /** Approved: the template choice is locked (`CONSULTATION_APPROVED`). */
  approved: boolean;
  departments: DepartmentOption[];
  /** The unsent pick: `undefined` = leave, `null` = "use the default", a slug = set. */
  templateChoice: string | null | undefined;
  onTemplateChoiceChange: (choice: string | null | undefined) => void;
  /** A previous generate answered 403 `TEMPLATE_CHOICE_NOT_ALLOWED`: only the consultation's doctor chooses. */
  choiceNotAllowed: boolean;
}

function templateLabel(template: SelectableTemplate): string {
  return template.name ?? template.slug;
}

function ProvenanceTemplateChip({ resolved }: { resolved: ConsultationDocumentTemplate }) {
  const text = `Template: ${resolved.name ?? resolved.slug} · ${FROM_LABELS[resolved.resolvedFrom]} · ${VIA_LABELS[resolved.resolvedVia]}`;
  return (
    <Badge variant="outline" data-testid="provenance-template" title={text} className="max-w-full min-w-0 gap-1">
      <IconFileText aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{text}</span>
    </Badge>
  );
}

function ProvenanceStyleChip({ style }: { style: ConsultationWritingStyle }) {
  const none = style.resolvedFrom === 'none';
  const source = style.profileKind === 'doctor' ? 'Your style' : style.resolvedFrom === 'department' ? 'Department house style' : 'Hospital style';
  const text = none
    ? 'Writing style: none'
    : `Writing style: ${source}${style.styleApplied ? ' · style applied' : ''}${style.rulesApplied ? ' · rules applied' : ''}`;
  return (
    <Badge variant="outline" data-testid="provenance-style" title={text} className="max-w-full min-w-0 gap-1">
      <IconPencil aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{text}</span>
    </Badge>
  );
}

function departmentErrorMessage(error: unknown): string {
  const code = personalizationErrorCode(error);
  if (code === 'DEPARTMENT_FIXED_AT_OPEN') return 'The department can no longer be changed: the consultation has started.';
  if (code === 'DEPARTMENT_NOT_ASSIGNED') return 'You are not a member of that department.';
  if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition))
    return 'The consultation changed elsewhere. It has been reloaded; try again.';
  return error instanceof GatewayError ? error.message : 'Could not change the department.';
}

export function NotePersonalizationPanel({
  consultationId,
  status,
  approved,
  departments,
  templateChoice,
  onTemplateChoiceChange,
  choiceNotAllowed,
}: NotePersonalizationPanelProps) {
  const uid = useId();
  const [expanded, setExpanded] = useState(false);
  const detail = useConsultationDetail(consultationId);
  const resolved = useConsultationTemplate(consultationId);
  const selectable = useSelectableTemplates(consultationId);
  const writingStyle = useConsultationWritingStyle(consultationId);
  const changeDepartment = useChangeConsultationDepartment(consultationId);

  if (!consultationId) return null;

  const isOpen = normalizeScribeStatus(status)?.status === 'OPEN';
  const currentDepartmentId = detail.data?.data.departmentId ?? null;
  const currentDepartment = departments.find((department) => department.id === currentDepartmentId);
  const canChangeDepartment = isOpen && departments.length > 1 && !!detail.data?.etag;

  const overrideSlug = selectable.data?.overrideSlug ?? null;
  const locked = approved || choiceNotAllowed;
  const lockReason = approved
    ? 'The consultation is approved, so its template can no longer be changed.'
    : choiceNotAllowed
      ? 'Only the consultation’s doctor can choose its template.'
      : null;

  const selectedValue = templateChoice === undefined ? (overrideSlug ?? AUTO) : templateChoice === null ? DEFAULT : templateChoice;

  function pickTemplate(value: string) {
    if (value === AUTO) return onTemplateChoiceChange(undefined);
    if (value === DEFAULT) return onTemplateChoiceChange(null);
    onTemplateChoiceChange(value === overrideSlug ? undefined : value);
  }

  function pickDepartment(departmentId: string) {
    const etag = detail.data?.etag;
    if (!etag || departmentId === currentDepartmentId) return;
    changeDepartment.mutate(
      { departmentId, etag },
      {
        onSuccess: () => toast.success('Department changed'),
        onError: (error) => toast.error(departmentErrorMessage(error)),
      },
    );
  }

  const loading = selectable.isPending || resolved.isPending;
  const templates = selectable.data?.data ?? [];
  const known = overrideSlug ? templates.some((template) => template.slug === overrideSlug) : true;

  return (
    <div className="flex shrink-0 flex-col gap-2 border-t p-3" role="group" aria-label="Note personalization">
      <div className="flex items-start gap-2">
        {loading ? (
          <div data-testid="note-personalization-skeleton" className="flex min-w-0 flex-1 flex-wrap gap-1.5" aria-hidden>
            <Skeleton className="h-5 w-48 rounded-full" />
            <Skeleton className="h-5 w-32 rounded-full" />
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" aria-live="polite">
            {resolved.data ? <ProvenanceTemplateChip resolved={resolved.data} /> : null}
            {writingStyle.data ? <ProvenanceStyleChip style={writingStyle.data} /> : null}
            {templateChoice !== undefined ? (
              <Badge variant="secondary" data-testid="pending-template-choice">
                New template choice {'·'} applies when you generate
              </Badge>
            ) : null}
          </div>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2 text-xs"
          aria-label="Change note settings"
          aria-expanded={expanded}
          aria-controls={`${uid}-settings`}
          onClick={() => setExpanded((open) => !open)}
        >
          <IconAdjustmentsHorizontal aria-hidden className="size-3.5" />
          {expanded ? 'Done' : 'Change'}
        </Button>
      </div>

      {selectable.isError ? (
        <div role="alert" className="text-destructive flex flex-wrap items-center gap-2 text-xs">
          Could not load the note templates.
          <Button variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={() => void selectable.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}

      {expanded ? (
        <div id={`${uid}-settings`} className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {canChangeDepartment ? (
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <Label htmlFor={`${uid}-department`} className="text-xs">
                  Department
                </Label>
                <NativeSelect
                  id={`${uid}-department`}
                  value={currentDepartmentId ?? ''}
                  disabled={changeDepartment.isPending}
                  onChange={(event) => pickDepartment(event.target.value)}
                  className="h-8 text-xs"
                >
                  {currentDepartmentId === null ? <NativeSelectOption value="">Not set</NativeSelectOption> : null}
                  {departments.map((department) => (
                    <NativeSelectOption key={department.id} value={department.id}>
                      {department.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            ) : currentDepartmentId ? (
              <p className="text-muted-foreground text-xs">
                Department <span className="text-foreground font-medium">{currentDepartment?.name ?? currentDepartmentId}</span>
                {!isOpen ? ` ${'·'} fixed once the consultation starts` : ''}
              </p>
            ) : null}
          </div>
          {loading || selectable.isError ? null : templates.length === 0 ? (
            <p className="text-muted-foreground text-xs">No note template is available for this consultation.</p>
          ) : (
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${uid}-template`} className="text-xs">
                Note template
              </Label>
              <NativeSelect
                id={`${uid}-template`}
                aria-label="Note template"
                value={selectedValue}
                disabled={locked}
                onChange={(event) => pickTemplate(event.target.value)}
                className="h-8 text-xs"
              >
                {!overrideSlug ? (
                  <NativeSelectOption value={AUTO}>
                    Automatic {'—'} {resolved.data?.name ?? resolved.data?.slug ?? 'by your department and hospital'}
                  </NativeSelectOption>
                ) : null}
                <NativeSelectOption value={DEFAULT}>Use the default (clear my choice)</NativeSelectOption>
                {!known && overrideSlug ? <NativeSelectOption value={overrideSlug}>{overrideSlug}</NativeSelectOption> : null}
                {TIER_GROUPS.map(({ tier, label }) => {
                  const inTier = templates.filter((template) => template.tier === tier);
                  if (inTier.length === 0) return null;
                  return (
                    <NativeSelectOptGroup key={tier} label={label}>
                      {inTier.map((template) => (
                        <NativeSelectOption key={template.slug} value={template.slug}>
                          {templateLabel(template)}
                          {template.isTenantDefault ? ' (hospital default)' : ''}
                        </NativeSelectOption>
                      ))}
                    </NativeSelectOptGroup>
                  );
                })}
              </NativeSelect>
              {lockReason ? (
                <p data-slot="template-reason" className="text-muted-foreground text-xs">
                  {lockReason}
                </p>
              ) : (
                <p className="text-muted-foreground text-xs">Applies when you generate the note, and stays for this consultation.</p>
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
