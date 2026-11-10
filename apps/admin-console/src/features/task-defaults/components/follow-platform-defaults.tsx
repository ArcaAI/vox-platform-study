'use client';

import { useId } from 'react';
import { toast } from 'sonner';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { useSavePlatformDefaultsSetting, type PlatformDefaultsSwitchView } from '../api/hooks';
import { FOLLOW_OVERRIDE_KEYS, FOLLOW_PLATFORM_DEFAULTS_KEY, type FollowOverride, type TaskInfo } from '../api/types';

const SWITCH_LABEL = 'Use platform defaults when your own choices fail';

/**
 * TASK-1168 AC-9, AC-11 — the tenant-wide "Follow platform defaults" switch. A platform admin
 * working as the tenant sees it read-only with `readOnlyReason` (same rule as the model opt-outs).
 */
export function FollowPlatformDefaultsPanel({
  view,
  tenantLabel,
  readOnlyReason,
}: {
  view: PlatformDefaultsSwitchView;
  tenantLabel: string;
  readOnlyReason: string | null;
}) {
  const uid = useId();
  const save = useSavePlatformDefaultsSetting('tenant');
  const disabled = readOnlyReason !== null || view.isPending || view.error !== null || save.isPending;

  function change(next: boolean) {
    save.mutate(
      { key: FOLLOW_PLATFORM_DEFAULTS_KEY, value: next, etag: view.etags[FOLLOW_PLATFORM_DEFAULTS_KEY] ?? null },
      {
        onSuccess: () => toast.success(next ? `Platform defaults are on for ${tenantLabel}` : `Platform defaults are off for ${tenantLabel}`),
        onError: (error) => toast.error(`Nothing was saved. ${error.message}`),
      },
    );
  }

  return (
    <section aria-labelledby={`${uid}-title`} className="bg-card flex flex-col gap-2 rounded-lg border p-4">
      <h2 id={`${uid}-title`} className="text-sm font-medium">
        Follow platform defaults
      </h2>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id={`${uid}-label`} className="text-sm">
            {SWITCH_LABEL}
          </span>
          <p id={`${uid}-help`} className="text-muted-foreground text-xs">
            If every model your agents and your defaults name fails, HOPE&rsquo;s platform default runs. Off: the request stops and the doctor can retry.
          </p>
        </div>
        {view.isPending ? (
          <Skeleton aria-hidden className="h-5 w-16 rounded-full" />
        ) : (
          <span className="flex items-center gap-2">
            <Switch checked={view.follow} disabled={disabled} onCheckedChange={change} aria-label={SWITCH_LABEL} aria-describedby={`${uid}-help`} />
            <span className="text-xs">{view.follow ? 'On' : 'Off'}</span>
          </span>
        )}
      </div>
      {readOnlyReason ? <p className="text-muted-foreground text-xs">{readOnlyReason}</p> : null}
      {view.error ? <p className="text-muted-foreground text-xs">This setting could not be read, so it can&rsquo;t be changed right now.</p> : null}
    </section>
  );
}

/** The per-task "Uses platform default" choice: follow the hospital setting, or On / Off for this task. */
export function FollowOverrideSelect({ task, view, readOnlyReason }: { task: TaskInfo; view: PlatformDefaultsSwitchView; readOnlyReason: string | null }) {
  const save = useSavePlatformDefaultsSetting('tenant');
  const key = FOLLOW_OVERRIDE_KEYS[task.key];
  if (view.isPending) return <Skeleton aria-hidden className="h-9 w-36" />;

  function change(next: FollowOverride) {
    save.mutate(
      { key, value: next, etag: view.etags[key] ?? null },
      {
        onSuccess: () => toast.success(`${task.label}: saved. New requests use it within a minute.`),
        onError: (error) => toast.error(`Nothing was saved. ${error.message}`),
      },
    );
  }

  return (
    <NativeSelect
      aria-label={`Uses platform default for ${task.label}`}
      value={view.overrides[task.key]}
      disabled={readOnlyReason !== null || view.error !== null || save.isPending}
      onChange={(event) => change(event.target.value as FollowOverride)}
      className="min-w-36"
    >
      <NativeSelectOption value="inherit">{`Hospital setting (${view.follow ? 'On' : 'Off'})`}</NativeSelectOption>
      <NativeSelectOption value="on">On</NativeSelectOption>
      <NativeSelectOption value="off">Off</NativeSelectOption>
    </NativeSelect>
  );
}

/** "Not used" for a task whose platform default may not serve the tenant (AC-9). */
export function NotUsedNote({ task, view }: { task: TaskInfo; view: PlatformDefaultsSwitchView }) {
  const byOverride = view.overrides[task.key] === 'off';
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-sm font-medium">Not used</span>
      <span className="text-muted-foreground text-xs">{byOverride ? `Platform defaults are off for ${task.label}` : 'Platform defaults are off for your hospital'}</span>
    </div>
  );
}
