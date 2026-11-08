'use client';

import { useId, useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { NO_AGENT, STATUS_OPTIONS, TASK_OPTIONS, TIER_OPTIONS, WINDOW_OPTIONS } from '../api/labels';

export interface FilterState {
  tenant: string;
  provider: string;
  model: string;
  task: string;
  agent: string;
  tier: string;
  status: string;
  window: string;
}

interface Option {
  value: string;
  label: string;
}

function Select({ label, value, onChange, options, all }: { label: string; value: string; onChange: (value: string) => void; options: readonly Option[]; all?: string }) {
  const id = useId();
  return (
    <div className="flex min-w-36 flex-1 flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <NativeSelect id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {all ? <NativeSelectOption value="">{all}</NativeSelectOption> : null}
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

/** Filters for requests and attempts: tenant (platform view only), provider, model, agent, task, tier, status and time (at most 7 days). */
export function FiltersBar({
  state,
  onChange,
  tenants,
  providers,
  agents,
  showTenant,
  activeCount,
  onClear,
}: {
  state: FilterState;
  onChange: (patch: Partial<FilterState>) => void;
  tenants: readonly Option[];
  providers: readonly Option[];
  /** Agent slugs to offer; "All agents" and "No agent" are always there. */
  agents: readonly Option[];
  showTenant: boolean;
  activeCount: number;
  onClear: () => void;
}) {
  const modelId = useId();
  const [model, setModel] = useState(state.model);
  const [syncedModel, setSyncedModel] = useState(state.model);
  if (syncedModel !== state.model) {
    setSyncedModel(state.model);
    setModel(state.model);
  }
  return (
    <form
      aria-label="Request filters"
      className="bg-card flex flex-wrap items-end gap-3 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onChange({ model: model.trim() });
      }}
    >
      {showTenant ? <Select label="Tenant" value={state.tenant} onChange={(tenant) => onChange({ tenant })} options={tenants} all="All tenants" /> : null}
      <Select label="Provider" value={state.provider} onChange={(provider) => onChange({ provider })} options={providers} all="All providers" />
      <div className="flex min-w-36 flex-1 flex-col gap-1.5">
        <Label htmlFor={modelId} className="text-xs">
          Model
        </Label>
        <Input id={modelId} value={model} placeholder="All models" onChange={(event) => setModel(event.target.value)} onBlur={() => model.trim() !== state.model && onChange({ model: model.trim() })} />
      </div>
      <Select label="Agent" value={state.agent} onChange={(agent) => onChange({ agent })} options={[{ value: NO_AGENT, label: 'No agent' }, ...agents]} all="All agents" />
      <Select label="Task" value={state.task} onChange={(task) => onChange({ task })} options={TASK_OPTIONS} all="All tasks" />
      <Select label="Tier" value={state.tier} onChange={(tier) => onChange({ tier })} options={TIER_OPTIONS} all="All tiers" />
      <Select label="Status" value={state.status} onChange={(status) => onChange({ status })} options={STATUS_OPTIONS} all="All statuses" />
      <Select label="Time" value={state.window} onChange={(window) => onChange({ window })} options={WINDOW_OPTIONS} />
      <Button type="button" variant="ghost" size="sm" onClick={onClear} disabled={activeCount === 0} aria-label="Reset all filters">
        Reset
      </Button>
    </form>
  );
}
