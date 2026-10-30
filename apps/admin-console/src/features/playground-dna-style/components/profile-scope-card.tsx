'use client';

import { useId } from 'react';
import { Card, CardContent, CardHeader } from '@arcaai/ui/components/shadcn/card';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { ErrorState } from '@/shared/state/error-state';
import type { useMyDepartments } from '../api';

/** The order a note's writing style is chosen in (OD-8): the first profile that exists wins. */
const RESOLUTION_ORDER = [
  'Your profile for the consultation\u2019s department',
  'Your general profile',
  'The department house style',
  'The hospital style',
  'None \u2014 no writing style is applied',
];

/**
 * TASK-1102 (OD-8, OD-9, OD-13) — which of the doctor's profiles an action builds, and how the profiles
 * are used. A doctor keeps one GENERAL profile plus one per department; the choice below applies to
 * Generate and Ingest. "General" is the default and leaves `departmentId` out of the request.
 */
export function ProfileScopeCard({
  departments,
  value,
  onChange,
  disabled,
}: {
  departments: ReturnType<typeof useMyDepartments>;
  /** The chosen department id; '' = the general profile. */
  value: string;
  onChange: (departmentId: string) => void;
  disabled: boolean;
}) {
  const uid = useId();
  const list = departments.data ?? [];

  return (
    <Card className="gap-4" role="region" aria-labelledby={`${uid}-heading`}>
      <CardHeader>
        <h2 id={`${uid}-heading`} className="text-sm leading-none font-medium">
          Which profile
        </h2>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {departments.isPending ? (
          <div className="flex flex-col gap-2" aria-hidden>
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : departments.isError ? (
          <ErrorState title={'Couldn\u2019t load your departments'} error={departments.error} onRetry={() => void departments.refetch()} />
        ) : list.length > 0 ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${uid}-department`}>Build the profile for</Label>
            <NativeSelect id={`${uid}-department`} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
              <NativeSelectOption value="">General (all my departments)</NativeSelectOption>
              {list.map((department) => (
                <NativeSelectOption key={department.id} value={department.id}>
                  {department.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-muted-foreground text-xs">Applies to Generate and to Ingest below. A department profile is used only for consultations in that department.</p>
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">You belong to no department, so only your general profile can be built.</p>
        )}
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium">How a note&rsquo;s writing style is chosen</h3>
          <ol className="text-muted-foreground flex list-decimal flex-col gap-1 pl-5 text-xs">
            {RESOLUTION_ORDER.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="text-muted-foreground text-xs">
            The first one that exists is used. Your DNA on/off switch is global: it applies in every tenant you work in and to every profile, and the order
            above only decides which profile supplies the style when it is on.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
