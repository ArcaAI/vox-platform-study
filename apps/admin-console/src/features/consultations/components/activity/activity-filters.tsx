'use client';

import { useId } from 'react';
import type { ActivityEntry, ActivityKind } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { ButtonGroup } from '@arcaai/ui/components/shadcn/button-group';
import type { ActivityFilters } from '../../api';
import { kindLabel } from './activity-format';
import type { ItemGuardrailCounts } from './activity-item-row';

/**
 * TASK-1078 — the activity filters, as one ButtonGroup of groups inside the Activity tab plus a
 * sub-filter row for the selected group. Kind groups narrow the gateway query (`kinds`); the AI-run
 * group asks for AI-produced items (`aiRuns`) and sub-filters by agent / stop reason on the loaded
 * rows; the guardrail group filters the loaded rows by their guardrail outcome.
 */
export const ACTIVITY_GROUPS = ['transcript', 'notes', 'ai', 'guardrail', 'other'] as const;
export type ActivityGroup = (typeof ACTIVITY_GROUPS)[number];
export type GuardrailOutcome = 'warned' | 'blocked' | 'open';

const GROUP_LABEL: Record<ActivityGroup, string> = {
  transcript: 'Transcript',
  notes: 'Notes',
  ai: 'AI runs',
  guardrail: 'Guardrail',
  other: 'Other',
};

export const GROUP_KINDS: Partial<Record<ActivityGroup, readonly ActivityKind[]>> = {
  transcript: ['TRANSCRIPT_SEGMENT', 'FULL_TRANSCRIPT', 'RECORDING'],
  notes: ['NOTE', 'PRE_SUMMARY', 'CASE_NOTE'],
  other: ['ATTACHMENT', 'FACT_LEDGER', 'ENCOUNTER_RECAP', 'STRUCTURED', 'FEEDBACK', 'LIFECYCLE'],
};

const KIND_SUB_LABEL: Partial<Record<ActivityGroup, { group: string; all: string }>> = {
  transcript: { group: 'Transcript type', all: 'All transcript' },
  notes: { group: 'Note type', all: 'All notes' },
  other: { group: 'Item type', all: 'All other' },
};

const GUARDRAIL_OUTCOMES: { value: GuardrailOutcome; label: string; description: string }[] = [
  { value: 'warned', label: 'Warned', description: 'Items a guardrail check warned on' },
  { value: 'blocked', label: 'Blocked', description: 'Items a guardrail check blocked or withheld' },
  { value: 'open', label: 'Open', description: 'Items with a notice that asks for acknowledgement' },
];

export interface ActivityFilterState {
  group: ActivityGroup | null;
  kinds: ActivityKind[];
  edited: boolean;
  agent: string | null;
  stop: string | null;
  gr: GuardrailOutcome | null;
}

/** The gateway query for the current filter state (kind groups narrow server-side). */
export function serverActivityFilters(state: ActivityFilterState, legacy: { aiRuns?: boolean; encounterSeq?: number }): ActivityFilters {
  const groupKinds = state.group ? GROUP_KINDS[state.group] : undefined;
  const kinds = state.kinds.length > 0 ? state.kinds : groupKinds ? [...groupKinds] : undefined;
  return {
    kinds,
    edited: state.edited || undefined,
    aiRuns: state.group === 'ai' || legacy.aiRuns ? true : undefined,
    encounterSeq: legacy.encounterSeq,
  };
}

/** A run's stop reason as a filter value (`unknown` when the gateway did not record one). */
export const stopReasonOf = (entry: ActivityEntry) => (entry.entryType === 'item' && entry.run ? (entry.run.stopReason ?? 'unknown') : null);

/** The guardrail outcomes of an item: the gateway's marker wins over the derived counts. */
export function guardrailOutcomes(
  entry: ActivityEntry,
  counts: ItemGuardrailCounts | undefined,
  openItems: ReadonlySet<string>,
): Set<GuardrailOutcome> {
  const outcomes = new Set<GuardrailOutcome>();
  if (entry.entryType !== 'item') return outcomes;
  const marker = entry.guardrailStatus;
  if (marker === 'WARNED') outcomes.add('warned');
  else if (marker === 'BLOCKED' || marker === 'WITHHELD') outcomes.add('blocked');
  else if (marker === undefined && counts) {
    if (counts.warn > 0) outcomes.add('warned');
    if (counts.block > 0) outcomes.add('blocked');
  }
  if (openItems.has(entry.id)) outcomes.add('open');
  return outcomes;
}

/** The loaded-row (client-side) half of the filters. */
export function matchesClientFilters(
  entry: ActivityEntry,
  state: ActivityFilterState,
  guardrail: { counts: ReadonlyMap<string, ItemGuardrailCounts>; openItems: ReadonlySet<string> },
): boolean {
  if (state.group === 'ai') {
    if (entry.entryType !== 'item' || !entry.run) return false;
    if (state.agent && entry.run.agentSlug !== state.agent) return false;
    if (state.stop && stopReasonOf(entry) !== state.stop) return false;
  }
  if (state.group === 'guardrail') {
    const outcomes = guardrailOutcomes(entry, entry.entryType === 'item' ? guardrail.counts.get(entry.id) : undefined, guardrail.openItems);
    return state.gr ? outcomes.has(state.gr) : outcomes.size > 0;
  }
  return true;
}

function Toggle({ pressed, onClick, children, title }: { pressed: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <Button type="button" size="sm" variant={pressed ? 'default' : 'outline'} aria-pressed={pressed} title={title} onClick={onClick}>
      {children}
    </Button>
  );
}

/** One labelled sub-filter row; the group scrolls on its own when it is wider than a phone. */
function SubFilter<T extends string>({
  label,
  allLabel,
  options,
  value,
  onChange,
}: {
  label: string;
  allLabel: string;
  options: { value: T; label: string; title?: string }[];
  value: T | null;
  onChange: (value: T | null) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span id={id} className="text-muted-foreground text-xs font-medium">
        {label}
      </span>
      <div className="max-w-full overflow-x-auto">
        <ButtonGroup aria-labelledby={id}>
          <Toggle pressed={value === null} onClick={() => onChange(null)}>
            {allLabel}
          </Toggle>
          {options.map((option) => (
            <Toggle
              key={option.value}
              pressed={value === option.value}
              title={option.title}
              onClick={() => onChange(value === option.value ? null : option.value)}
            >
              {option.label}
            </Toggle>
          ))}
        </ButtonGroup>
      </div>
    </div>
  );
}

export function ActivityFilterBar({
  state,
  onChange,
  agents,
  stopReasons,
}: {
  state: ActivityFilterState;
  /** A partial update; switching group clears every sub-filter. */
  onChange: (next: Partial<ActivityFilterState>) => void;
  /** Agents / stop reasons seen on the loaded AI rows (the AI-run sub-filters). */
  agents: string[];
  stopReasons: string[];
}) {
  const selectGroup = (group: ActivityGroup | null) => onChange({ group, kinds: [], agent: null, stop: null, gr: null });
  const kindSub = state.group ? KIND_SUB_LABEL[state.group] : undefined;
  const groupKinds = state.group ? GROUP_KINDS[state.group] : undefined;
  return (
    <div data-slot="activity-filters" className="flex shrink-0 flex-col gap-2 pb-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="max-w-full overflow-x-auto">
          <ButtonGroup aria-label="Activity type">
            <Toggle pressed={state.group === null} onClick={() => selectGroup(null)}>
              All
            </Toggle>
            {ACTIVITY_GROUPS.map((group) => (
              <Toggle key={group} pressed={state.group === group} onClick={() => selectGroup(state.group === group ? null : group)}>
                {GROUP_LABEL[group]}
              </Toggle>
            ))}
          </ButtonGroup>
        </div>
        <Toggle pressed={state.edited} onClick={() => onChange({ edited: !state.edited })}>
          Edited only
        </Toggle>
      </div>
      {kindSub && groupKinds ? (
        <SubFilter
          label={kindSub.group}
          allLabel={kindSub.all}
          options={groupKinds.map((kind) => ({ value: kind, label: kindLabel(kind) }))}
          value={state.kinds.length === 1 ? state.kinds[0] : null}
          onChange={(kind) => onChange({ kinds: kind ? [kind] : [] })}
        />
      ) : null}
      {state.group === 'ai' ? (
        <>
          {agents.length > 0 ? (
            <SubFilter
              label="Agent"
              allLabel="All agents"
              options={agents.map((agent) => ({ value: agent, label: agent }))}
              value={state.agent}
              onChange={(agent) => onChange({ agent })}
            />
          ) : null}
          {stopReasons.length > 0 ? (
            <SubFilter
              label="Status"
              allLabel="Any status"
              options={stopReasons.map((stop) => ({ value: stop, label: stop }))}
              value={state.stop}
              onChange={(stop) => onChange({ stop })}
            />
          ) : null}
        </>
      ) : null}
      {state.group === 'guardrail' ? (
        <SubFilter
          label="Guardrail outcome"
          allLabel="Any outcome"
          options={GUARDRAIL_OUTCOMES.map((outcome) => ({ value: outcome.value, label: outcome.label, title: outcome.description }))}
          value={state.gr}
          onChange={(gr) => onChange({ gr })}
        />
      ) : null}
    </div>
  );
}
