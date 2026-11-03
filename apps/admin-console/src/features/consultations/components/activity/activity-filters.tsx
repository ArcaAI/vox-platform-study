'use client';

import { useId } from 'react';
import { RUN_OUTCOMES, type ActivityEntry, type ActivityGuardrailFilter, type ActivityKind, type RunOutcome } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { ButtonGroup } from '@arcaai/ui/components/shadcn/button-group';
import type { ActivityFilters } from '../../api';
import { kindLabel } from './activity-format';
import type { ItemGuardrailCounts } from './activity-item-row';

/**
 * TASK-1078 — the activity filters, as one ButtonGroup of groups inside the Timeline tab plus a
 * sub-filter row for the selected group. Every sub-filter is a gateway query parameter: kind groups
 * narrow `kinds`; the guardrail group narrows by `guardrail`. Only "Guardrail, any outcome" filters
 * the loaded rows, since the gateway has no "any guardrail outcome" filter.
 *
 * TASK-1079 OD-1 — "AI runs" is no longer a Timeline group: it is its own tab (a runs table), whose
 * `RunFilterBar` narrows by `agent` / `node` / `outcome` / `stopReason` (`serverRunFilters`).
 */
export const ACTIVITY_GROUPS = ['session', 'transcript', 'notes', 'attachments', 'guardrail', 'other'] as const;
export type ActivityGroup = (typeof ACTIVITY_GROUPS)[number];
export type GuardrailOutcome = ActivityGuardrailFilter;

const GROUP_LABEL: Record<ActivityGroup, string> = {
  session: 'Session',
  transcript: 'Transcript',
  notes: 'Notes',
  attachments: 'Attachments',
  guardrail: 'Guardrail',
  other: 'Other',
};

export const GROUP_KINDS: Partial<Record<ActivityGroup, readonly ActivityKind[]>> = {
  session: ['LIFECYCLE'],
  transcript: ['TRANSCRIPT_SEGMENT', 'FULL_TRANSCRIPT', 'RECORDING'],
  notes: ['NOTE', 'PRE_SUMMARY', 'CASE_NOTE'],
  attachments: ['ATTACHMENT'],
  other: ['FACT_LEDGER', 'ENCOUNTER_RECAP', 'STRUCTURED', 'FEEDBACK'],
};

const KIND_SUB_LABEL: Partial<Record<ActivityGroup, { group: string; all: string }>> = {
  transcript: { group: 'Transcript type', all: 'All transcript' },
  notes: { group: 'Note type', all: 'All notes' },
  other: { group: 'Item type', all: 'All other' },
};

const GUARDRAIL_OUTCOMES: { value: GuardrailOutcome; label: string; description: string }[] = [
  { value: 'warned', label: 'Warned', description: 'Items a guardrail check warned on' },
  { value: 'blocked', label: 'Blocked', description: 'Items a guardrail check blocked or withheld' },
  { value: 'open', label: 'Open', description: 'Items with a guardrail notice nobody has acknowledged yet' },
];

const OUTCOME_LABEL: Record<RunOutcome, string> = { succeeded: 'Succeeded', degraded: 'Degraded', failed: 'Failed', skipped: 'Skipped' };

export interface ActivityFilterState {
  group: ActivityGroup | null;
  kinds: ActivityKind[];
  edited: boolean;
  agent: string | null;
  node: string | null;
  outcome: RunOutcome | null;
  stop: string | null;
  gr: GuardrailOutcome | null;
}

/** The gateway query for the Timeline's filter state. */
export function serverActivityFilters(state: ActivityFilterState, legacy: { aiRuns?: boolean; encounterSeq?: number }): ActivityFilters {
  const groupKinds = state.group ? GROUP_KINDS[state.group] : undefined;
  const kinds = state.kinds.length > 0 ? state.kinds : groupKinds ? [...groupKinds] : undefined;
  return {
    kinds,
    edited: state.edited || undefined,
    aiRuns: legacy.aiRuns ? true : undefined,
    encounterSeq: legacy.encounterSeq,
    guardrail: state.group === 'guardrail' ? (state.gr ?? undefined) : undefined,
  };
}

/** TASK-1079 — the gateway query for the AI runs tab: AI-produced items of the run kinds, ungrouped. */
export function serverRunFilters(
  state: Pick<ActivityFilterState, 'agent' | 'node' | 'outcome' | 'stop'>,
  aiRunKinds: readonly ActivityKind[],
): ActivityFilters {
  return {
    aiRuns: true,
    grouping: 'none',
    kinds: [...aiRunKinds],
    agent: state.agent ?? undefined,
    node: state.node ?? undefined,
    outcome: state.outcome ?? undefined,
    stopReason: state.stop ?? undefined,
  };
}

/** The guardrail outcomes of an item: the gateway's marker and notices win over the derived counts. */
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
  const open = entry.guardrailNotices ? entry.guardrailNotices.some((notice) => notice.status === 'OPEN') : openItems.has(entry.id);
  if (open) outcomes.add('open');
  return outcomes;
}

/** The loaded-row half: only "Guardrail, any outcome" (every other sub-filter is server-side). */
export function matchesClientFilters(
  entry: ActivityEntry,
  state: ActivityFilterState,
  guardrail: { counts: ReadonlyMap<string, ItemGuardrailCounts>; openItems: ReadonlySet<string> },
): boolean {
  if (state.group === 'guardrail' && !state.gr) {
    return guardrailOutcomes(entry, entry.entryType === 'item' ? guardrail.counts.get(entry.id) : undefined, guardrail.openItems).size > 0;
  }
  return true;
}

/** The distinct agents / nodes / stop reasons on the loaded AI rows, plus the selected value (so it stays visible). */
export function runFilterOptions(entries: readonly ActivityEntry[], state: Pick<ActivityFilterState, 'agent' | 'node' | 'stop'>) {
  const agents = new Set<string>(state.agent ? [state.agent] : []);
  const nodes = new Set<string>(state.node ? [state.node] : []);
  const stops = new Set<string>(state.stop ? [state.stop] : []);
  for (const entry of entries) {
    if (entry.entryType !== 'item' || !entry.run) continue;
    if (entry.run.agentSlug) agents.add(entry.run.agentSlug);
    if (entry.run.nodeId) nodes.add(entry.run.nodeId);
    if (entry.run.stopReason) stops.add(entry.run.stopReason);
  }
  return { agents: [...agents].sort(), nodes: [...nodes].sort(), stops: [...stops].sort() };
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
  extra,
}: {
  state: ActivityFilterState;
  /** A partial update; switching group clears every sub-filter. */
  onChange: (next: Partial<ActivityFilterState>) => void;
  /** Extra controls on the group row (e.g. the active encounter filter). */
  extra?: React.ReactNode;
}) {
  const selectGroup = (group: ActivityGroup | null) => onChange({ group, kinds: [], gr: null });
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
        {extra}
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

/** TASK-1079 — the AI runs tab's sub-filters (agent / node / outcome / stop reason, all gateway-side). */
export function RunFilterBar({
  state,
  onChange,
  agents,
  nodes,
  stopReasons,
}: {
  state: Pick<ActivityFilterState, 'agent' | 'node' | 'outcome' | 'stop'>;
  onChange: (next: Partial<ActivityFilterState>) => void;
  /** Agents / nodes / stop reasons seen on the loaded runs (plus the selected value). */
  agents: string[];
  nodes: string[];
  stopReasons: string[];
}) {
  return (
    <div data-slot="run-filters" className="flex shrink-0 flex-col gap-2 pb-3">
      {agents.length > 0 ? (
        <SubFilter
          label="Agent"
          allLabel="All agents"
          options={agents.map((agent) => ({ value: agent, label: agent }))}
          value={state.agent}
          onChange={(agent) => onChange({ agent })}
        />
      ) : null}
      {nodes.length > 0 ? (
        <SubFilter
          label="Node"
          allLabel="All nodes"
          options={nodes.map((node) => ({ value: node, label: node }))}
          value={state.node}
          onChange={(node) => onChange({ node })}
        />
      ) : null}
      <SubFilter
        label="Outcome"
        allLabel="Any outcome"
        options={RUN_OUTCOMES.map((outcome) => ({ value: outcome, label: OUTCOME_LABEL[outcome] }))}
        value={state.outcome}
        onChange={(outcome) => onChange({ outcome })}
      />
      {stopReasons.length > 0 ? (
        <SubFilter
          label="Stop reason"
          allLabel="Any stop reason"
          options={stopReasons.map((stop) => ({ value: stop, label: stop }))}
          value={state.stop}
          onChange={(stop) => onChange({ stop })}
        />
      ) : null}
    </div>
  );
}
