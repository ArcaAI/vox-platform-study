'use client';

import { useId } from 'react';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { AI_PLANS, AI_PLAN_LABEL, type AiPlan } from '../api/platform-models';

/** "Who can use this model" — every tenant, or only tenants on the chosen plans (D-3). */
export interface AvailabilityChoice {
  mode: 'all' | 'plans';
  plans: AiPlan[];
}

export const ALL_TENANTS: AvailabilityChoice = { mode: 'all', plans: [] };

export function choiceFromPlans(plans: readonly string[] | null | undefined): AvailabilityChoice {
  const chosen = AI_PLANS.filter((plan) => plans?.includes(plan));
  return chosen.length === 0 ? ALL_TENANTS : { mode: 'plans', plans: chosen };
}

/** The `limitedToPlans` the API takes: empty = every tenant. */
export function plansOfChoice(choice: AvailabilityChoice): AiPlan[] {
  return choice.mode === 'all' ? [] : choice.plans;
}

/** `Only tenants on chosen plans` with no plan ticked would silently mean "everyone"; the form blocks it instead. */
export function availabilityChoiceError(choice: AvailabilityChoice): string | null {
  return choice.mode === 'plans' && choice.plans.length === 0 ? 'Choose at least one plan, or choose All tenants.' : null;
}

export function AvailabilityField({
  value,
  onChange,
  disabled,
  legend = 'Who can use these models',
}: {
  value: AvailabilityChoice;
  onChange: (next: AvailabilityChoice) => void;
  disabled?: boolean;
  legend?: string;
}) {
  const uid = useId();
  const error = availabilityChoiceError(value);

  function togglePlan(plan: AiPlan, checked: boolean) {
    const plans = checked ? [...new Set([...value.plans, plan])] : value.plans.filter((candidate) => candidate !== plan);
    onChange({ mode: 'plans', plans: AI_PLANS.filter((candidate) => plans.includes(candidate)) });
  }

  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="text-sm font-medium">{legend}</legend>
      <RadioGroup
        value={value.mode}
        onValueChange={(next) => onChange(next === 'all' ? ALL_TENANTS : { mode: 'plans', plans: value.plans })}
        aria-label={legend}
        className="gap-2"
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem value="all" id={`${uid}-all`} />
          <Label htmlFor={`${uid}-all`}>All tenants</Label>
          <span className="text-muted-foreground text-xs">built-in for every tenant</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-2">
            <RadioGroupItem value="plans" id={`${uid}-plans`} />
            <Label htmlFor={`${uid}-plans`}>Only tenants on chosen plans</Label>
          </div>
          {AI_PLANS.map((plan) => (
            <div key={plan} className="flex items-center gap-2">
              <Checkbox
                id={`${uid}-${plan}`}
                checked={value.plans.includes(plan)}
                disabled={value.mode !== 'plans'}
                onCheckedChange={(checked) => togglePlan(plan, checked === true)}
              />
              <Label htmlFor={`${uid}-${plan}`}>{AI_PLAN_LABEL[plan]}</Label>
            </div>
          ))}
        </div>
      </RadioGroup>
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
