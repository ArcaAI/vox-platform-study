'use client';

/**
 * TASK-1069 P-1 (owner decision 2026-10-17) — an agent's reasoning, chosen by the tenant admin as
 * ONE choice: Off · Low · Medium · High, default Off.
 *
 * Agents are tenant-owned content, so this is the tenant's decision per agent (and per workflow,
 * through the agents a workflow runs). It is stored as the posture every call path already reads,
 * `parameters.generation.reasoning = { enabled, effort? }` (`agent-reasoning.ts`): Off is the
 * explicit `{ enabled: false }`, never an absent key, and each effort is `{ enabled: true, effort }`.
 * Like every parameter it lands on the DRAFT; a published version keeps the value it was published
 * with.
 *
 * Why the default is Off: the TASK-1069 A/B (36 note-generation calls) measured no consistent
 * quality gain from reasoning, at ~1,000 extra output tokens and +10–14 s (+40–55 %) per call.
 *
 * Two stored values fall outside the four choices — `{ enabled: true }` with no effort (the engine's
 * own budget) and the retired `effort: 'minimal'`. They are shown as what they are, never silently
 * re-mapped; choosing any of the four replaces them.
 */
import { IconAlertTriangle } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import type { ReasoningProviderSupport } from './reasoning-support';

export const REASONING_CHOICES = ['off', 'low', 'medium', 'high'] as const;
export type ReasoningChoice = (typeof REASONING_CHOICES)[number];
type LegacyChoice = 'legacy-on' | 'legacy-minimal';

const CHOICE_LABELS: Record<ReasoningChoice | LegacyChoice, string> = {
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  'legacy-on': "On — engine's own budget (current)",
  'legacy-minimal': 'Minimal (current)',
};

/** The posture `value` as the choice the editor shows. Absent reads as Off — the platform default. */
export function reasoningChoiceOf(value: unknown): ReasoningChoice | LegacyChoice {
  if (!value || typeof value !== 'object') return 'off';
  const { enabled, effort } = value as { enabled?: unknown; effort?: unknown };
  if (enabled !== true) return 'off';
  if (effort === 'low' || effort === 'medium' || effort === 'high') return effort;
  return effort === 'minimal' ? 'legacy-minimal' : 'legacy-on';
}

/** The posture a choice is stored as. */
export function reasoningFromChoice(choice: ReasoningChoice): { enabled: false } | { enabled: true; effort: Exclude<ReasoningChoice, 'off'> } {
  return choice === 'off' ? { enabled: false } : { enabled: true, effort: choice };
}

function isChoice(value: string): value is ReasoningChoice {
  return (REASONING_CHOICES as readonly string[]).includes(value);
}

/**
 * TASK-970 (F-2/F-4) — the bound model's reasoning-enforcement class. `unsupported` is an `Alert`
 * with `role="status"` (a real limitation, not an error — the owner's fail posture is
 * log-and-proceed, never a block on saving); the other two are quiet notes.
 */
export function ReasoningProviderSupportNote({ support }: { support: ReasoningProviderSupport | null | undefined }) {
  if (!support) return null;
  const { class: supportClass, providerLabel } = support;
  if (supportClass === 'unsupported') {
    return (
      <Alert role="status" className="[&>svg]:text-warning">
        <IconAlertTriangle aria-hidden />
        <AlertTitle>Not enforceable on {providerLabel}</AlertTitle>
        <AlertDescription>
          {providerLabel} has no way to receive this instruction for this model. The choice stays recorded on the agent, but the engine decides on
          its own — it may still reason, and bill for it, regardless of this setting.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <p className="text-muted-foreground text-xs">
      {supportClass === 'native-off'
        ? `${providerLabel} has a genuine off-switch for this model, so this choice reaches the engine as set.`
        : `${providerLabel} has no true off-switch for this model — "off" is approximated by asking for the engine's lowest reasoning effort, not a full stop.`}
    </p>
  );
}

export function ReasoningChoiceField({
  id,
  value,
  onChange,
  providerSupport,
  disabled,
}: {
  id: string;
  /** `parameters.generation.reasoning` as stored (or absent). */
  value: unknown;
  onChange: (next: ReturnType<typeof reasoningFromChoice>) => void;
  /** The bound model's provider support class (TASK-970), or `null`/absent when unknown. */
  providerSupport?: ReasoningProviderSupport | null;
  disabled?: boolean;
}) {
  const current = reasoningChoiceOf(value);
  const legacy = isChoice(current) ? null : current;

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>Reasoning</Label>
      <Select
        value={current}
        onValueChange={(next) => {
          if (isChoice(next)) onChange(reasoningFromChoice(next));
        }}
        disabled={disabled}
      >
        <SelectTrigger id={id} className="w-full" aria-describedby={`${id}-desc`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {legacy ? (
            <SelectItem value={legacy} disabled>
              {CHOICE_LABELS[legacy]}
            </SelectItem>
          ) : null}
          {REASONING_CHOICES.map((choice) => (
            <SelectItem key={choice} value={choice}>
              {CHOICE_LABELS[choice]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p id={`${id}-desc`} className="text-muted-foreground text-xs">
        Off by default. Reasoning lets the model think before it answers, which adds latency and billed output tokens — on clinical notes about
        1,000 more tokens and 10–14 s per call, with no measured quality gain. Turn it on only where this agent&apos;s job needs it. Whether the
        engine honours the choice depends on the model&apos;s provider.
      </p>
      <ReasoningProviderSupportNote support={providerSupport} />
    </div>
  );
}
