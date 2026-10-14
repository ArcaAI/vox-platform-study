'use client';

import { useState } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from '@arcaai/ui/components/shadcn/field';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { useRegistrySetting } from '../api/hooks';
import type { SettingScope } from '../api/types';
import {
  APPOINTMENT_DAY_TIME_ZONE_SETTING_KEY,
  DAILY_AT_PROBLEM,
  IDLE_HOURS_PROBLEM,
  autoClosePolicyProblem,
  hoursFromMinutes,
  minutesFromHours,
  readAutoClosePolicy,
  writeAutoClosePolicy,
  type AutoCloseMode,
} from './auto-close-policy';

/**
 * The dedicated control for `consultation.autoClose` inside the registry drawer.
 *
 * Idle mode is entered in HOURS (stored as whole minutes); daily mode takes a time of day, read in
 * the tenant's consultation-day time zone, which is shown beside it. The draft stays the JSON the
 * drawer saves, so loading, If-Match and conflicts are the drawer's as for every other key.
 * In daily mode the stored `idleMinutes` is kept as it is: the harness clinician-gate wait is
 * derived from it.
 */
export function AutoClosePolicyEditor({
  id,
  draft,
  onChange,
  disabled,
  scope,
}: {
  id: string;
  draft: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  scope: SettingScope;
}) {
  const policy = readAutoClosePolicy(draft);
  // The text being typed, kept while it still means the stored minutes ("1." while typing "1.5");
  // a value that changed underneath (a reload after a conflict) shows the stored one instead.
  const [hoursText, setHoursText] = useState<string | null>(null);
  const shownHours = hoursText !== null && minutesFromHours(hoursText) === policy.idleMinutes ? hoursText : hoursFromMinutes(policy.idleMinutes);

  const problem = autoClosePolicyProblem(policy);
  const hoursProblem = problem === IDLE_HOURS_PROBLEM ? problem : undefined;
  const timeProblem = problem === DAILY_AT_PROBLEM ? problem : undefined;

  const timeZoneRead = useRegistrySetting(APPOINTMENT_DAY_TIME_ZONE_SETTING_KEY, scope, policy.mode === 'daily');
  const timeZone = typeof timeZoneRead.data?.data?.value === 'string' ? timeZoneRead.data.data.value : null;

  const emit = (next: Partial<typeof policy>) => onChange(writeAutoClosePolicy({ ...policy, ...next }));

  return (
    <FieldSet id={id} className="gap-4">
      <FieldLegend variant="label">Close an untouched consultation</FieldLegend>
      <RadioGroup value={policy.mode} disabled={disabled} onValueChange={(mode) => emit({ mode: mode as AutoCloseMode })} className="gap-2">
        <div className="flex items-center gap-2">
          <RadioGroupItem id={`${id}-mode-idle`} value="idle" />
          <Label htmlFor={`${id}-mode-idle`}>After a period of inactivity</Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem id={`${id}-mode-daily`} value="daily" />
          <Label htmlFor={`${id}-mode-daily`}>At a time of day</Label>
        </div>
      </RadioGroup>

      {policy.mode === 'idle' ? (
        <Field data-invalid={hoursProblem ? true : undefined}>
          <FieldLabel htmlFor={`${id}-hours`}>Hours of inactivity *</FieldLabel>
          <Input
            id={`${id}-hours`}
            type="number"
            inputMode="decimal"
            min={0.25}
            max={168}
            step={0.25}
            value={shownHours}
            disabled={disabled}
            aria-invalid={hoursProblem ? true : undefined}
            aria-describedby={hoursProblem ? `${id}-hours-error` : `${id}-hours-help`}
            onChange={(event) => {
              setHoursText(event.target.value);
              emit({ idleMinutes: minutesFromHours(event.target.value) });
            }}
            className="w-40"
          />
          {hoursProblem ? (
            <FieldError id={`${id}-hours-error`}>{hoursProblem}</FieldError>
          ) : (
            <FieldDescription id={`${id}-hours-help`}>
              Closes once nothing has happened on the consultation for this long. From 0.25 to 168 hours (7 days).
            </FieldDescription>
          )}
        </Field>
      ) : (
        <Field data-invalid={timeProblem ? true : undefined}>
          <FieldLabel htmlFor={`${id}-daily-at`}>Close at *</FieldLabel>
          <Input
            id={`${id}-daily-at`}
            type="time"
            value={policy.dailyAt ?? ''}
            disabled={disabled}
            aria-invalid={timeProblem ? true : undefined}
            aria-describedby={timeProblem ? `${id}-daily-at-error` : `${id}-daily-at-help`}
            onChange={(event) => emit({ dailyAt: event.target.value === '' ? null : event.target.value })}
            className="w-40"
          />
          {timeProblem ? <FieldError id={`${id}-daily-at-error`}>{timeProblem}</FieldError> : null}
          <FieldDescription id={`${id}-daily-at-help`} className="flex flex-wrap items-center gap-1">
            Every day at this time, consultations last touched before it close. Time zone:{' '}
            {timeZoneRead.isLoading ? (
              <Skeleton className="inline-block h-4 w-28" />
            ) : (
              <span className="font-mono">{timeZone ?? 'the consultation-day time zone'}</span>
            )}
          </FieldDescription>
        </Field>
      )}
    </FieldSet>
  );
}
