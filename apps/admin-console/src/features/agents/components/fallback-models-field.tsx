'use client';

/**
 * TASK-1036 W2 (§8.6) — the fallback chain in the draft editor, edited by MODEL NAME.
 *
 * The draft editor used to print the chain as text with no way to change it; §8.6 lists fallbacks
 * among the few things a tenant sets. Same behaviour as the create wizard's list (add in order,
 * remove any), and the same TASK-958 option label, which names the connection a BYO model spends.
 *
 * TASK-1080 C1 #21 — the order IS the chain, so it can be changed: Move up / Move down buttons
 * (single-pointer and keyboard; no drag).
 *
 * TASK-1087 — each row also has an enabled Switch. A switched-off fallback stays in the chain, in
 * its place (dimmed), and the resolver skips it; the chain may even be all-off.
 */
import { useId } from 'react';
import { IconArrowDown, IconArrowUp, IconX } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import type { AgentFallbackEntry, AgentTask } from '../api';
import { fallbackModelOptionLabel, useTaskModelCatalogue } from './model-picker';

export interface FallbackModelsFieldProps {
  task: AgentTask;
  /** The primary model — never offered as its own fallback. */
  primaryModelId: string;
  value: AgentFallbackEntry[];
  onChange: (next: AgentFallbackEntry[]) => void;
  disabled?: boolean;
}

export function FallbackModelsField({ task, primaryModelId, value, onChange, disabled }: FallbackModelsFieldProps) {
  const id = useId();
  const catalogue = useTaskModelCatalogue(task);
  const label = (modelId: string) => {
    const model = catalogue.models.find((candidate) => candidate.id === modelId);
    return model ? fallbackModelOptionLabel(model, catalogue.providers) : 'Model no longer available';
  };
  const candidates = catalogue.models.filter((model) => model.usable && model.id !== primaryModelId && !value.some((entry) => entry.modelId === model.id));
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= value.length) return;
    const next = [...value];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <fieldset className="flex flex-col gap-1.5" aria-describedby={`${id}-desc`}>
      <legend className="text-sm font-medium">Fallback models</legend>
      <p id={`${id}-desc`} className="text-muted-foreground text-xs">
        Used in order when the main model is unavailable. Optional.
      </p>
      {value.length ? (
        <ol className="flex flex-col gap-1">
          {value.map(({ modelId, enabled }, index) => (
            <li key={modelId} className={`flex flex-wrap items-center gap-1 ${enabled ? '' : 'opacity-60'}`}>
              <Switch
                checked={enabled}
                disabled={disabled}
                aria-label={`Use fallback ${label(modelId)}`}
                onCheckedChange={(next) => onChange(value.map((entry) => (entry.modelId === modelId ? { ...entry, enabled: next } : entry)))}
              />
              <Button
                type="button"
                size="icon"
                variant="ghost"
                disabled={disabled || index === 0}
                aria-label={`Move ${label(modelId)} up`}
                onClick={() => move(index, -1)}
              >
                <IconArrowUp aria-hidden className="size-4" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                disabled={disabled || index === value.length - 1}
                aria-label={`Move ${label(modelId)} down`}
                onClick={() => move(index, 1)}
              >
                <IconArrowDown aria-hidden className="size-4" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                aria-label={`Remove fallback ${label(modelId)}`}
                onClick={() => onChange(value.filter((other) => other.modelId !== modelId))}
              >
                {index + 1}. {label(modelId)}
                <IconX aria-hidden className="size-3" />
              </Button>
            </li>
          ))}
        </ol>
      ) : null}
      <Select value="" onValueChange={(modelId) => onChange(value.some((entry) => entry.modelId === modelId) ? value : [...value, { modelId, enabled: true }])} disabled={disabled || candidates.length === 0}>
        <SelectTrigger id={`${id}-add`} aria-label="Add a fallback model" className="w-full">
          <SelectValue placeholder={candidates.length ? 'Add a fallback model' : 'No other model available'} />
        </SelectTrigger>
        <SelectContent>
          {candidates.map((model) => (
            <SelectItem key={model.id} value={model.id}>
              {fallbackModelOptionLabel(model, catalogue.providers)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </fieldset>
  );
}
