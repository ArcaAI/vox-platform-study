'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@arcaai/ui/components/shadcn/alert-dialog';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { registeredSelfHostedTypes, useInferenceEngines } from '@/shared/ai-platform/inference-engines';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import { MODEL_CATALOGUE_QUERY_KEY } from '@/shared/catalog/hooks';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { getProviderConnection, putProviderConnection, testProviderConnection } from '../../api/client';
import { providerConnectionKeys } from '../../api/keys';
import { registerModelsFromProvider, type TenantPlanValue } from '../../api/provider-plane';
import { gatewayErrorCode, type TestProviderConnectionResult } from '../../api/types';
import {
  baseUrlProblem,
  classifyProbe,
  emptyConnectForm,
  picksProblem,
  registerEntriesByService,
  slugOf,
  slugProblem,
  slugify,
  testBodyOf,
  upsertBodyOf,
  type ConnectForm,
  type ModelPick,
  type ProbeVerdict,
  type ProviderChoice,
} from '../../model/register-provider';
import { ConnectStep, DoneStep, ModelsStep, Stepper, TestStep, TypeStep, capabilitiesOf, choiceLabel, type TypedModel } from './register-steps';

type Step = 0 | 1 | 2 | 3;
type ConnectErrors = Partial<Record<'name' | 'slug' | 'baseUrl' | 'apiKey' | 'capabilities', string | null>>;

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'The request failed.';
}

function suggestedSlugOf(error: unknown): string | null {
  const suggested = (error as { details?: { suggestedSlug?: unknown } } | null)?.details?.suggestedSlug;
  return typeof suggested === 'string' ? suggested : null;
}

/** Register provider (boards `AIProviders-Register*`): Type · Connect · Test and discover · Register models. */
export function RegisterProviderWizard() {
  const queryClient = useQueryClient();
  const engines = useInferenceEngines();
  const engineTypes = useMemo(() => (engines.data ? registeredSelfHostedTypes(engines.data) : undefined), [engines.data]);
  const [step, setStep] = useState<Step>(0);
  const [choice, setChoice] = useState<ProviderChoice | null>(null);
  const [form, setForm] = useState<ConnectForm>(emptyConnectForm(['llm']));
  const [errors, setErrors] = useState<ConnectErrors>({});
  const [slugClash, setSlugClash] = useState<{ slug: string; suggestedSlug: string } | null>(null);
  const [verdict, setVerdict] = useState<ProbeVerdict | null>(null);
  const [probe, setProbe] = useState<TestProviderConnectionResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [typed, setTyped] = useState<TypedModel[]>([]);
  const [picks, setPicks] = useState<ModelPick[]>([]);
  const [plansMode, setPlansMode] = useState<'all' | 'plans'>('all');
  const [plans, setPlans] = useState<TenantPlanValue[]>([]);
  const [confirmUntested, setConfirmUntested] = useState(false);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{ registered: number; failures: string[] } | null>(null);
  const testRun = useRef(0);

  const label = choice ? choiceLabel(choice) : '';
  const displayName = form.name.trim() || label;

  function choose(next: ProviderChoice) {
    const sameKind = choice && choice.kind === next.kind;
    setChoice(next);
    // Keep what was typed; only the capabilities follow the new type when it changes kind or vendor.
    const allowed = capabilitiesOf(next);
    setForm((current) => ({
      ...current,
      capabilities: sameKind && next.kind === 'self-hosted' ? current.capabilities.filter((service) => allowed.includes(service)) : allowed.slice(0, 1),
    }));
  }

  function change(next: Partial<ConnectForm>) {
    setForm((current) => {
      const merged = { ...current, ...next };
      if (next.name !== undefined && !current.slugTouched) merged.slug = slugify(next.name);
      return merged;
    });
    if (next.slug !== undefined) setSlugClash(null);
    setErrors({});
  }

  function validate(): boolean {
    if (!choice) return false;
    const next: ConnectErrors = {};
    if (!form.name.trim()) next.name = 'Enter a name.';
    if (choice.kind === 'self-hosted') {
      next.slug = slugProblem(form.slug);
      next.baseUrl = baseUrlProblem(form.baseUrl);
      if (form.authMode === 'bearer' && !form.apiKey) next.apiKey = 'Enter the API key, or choose None if the server takes no key.';
    } else if (!form.apiKey) {
      next.apiKey = 'Enter the API key.';
    }
    if (form.capabilities.length === 0) next.capabilities = 'Choose at least one capability.';
    const clean = Object.fromEntries(Object.entries(next).filter(([, value]) => value)) as ConnectErrors;
    setErrors(clean);
    return Object.keys(clean).length === 0;
  }

  async function runTest() {
    if (!choice) return;
    const run = ++testRun.current;
    setStep(2);
    setTesting(true);
    setVerdict(null);
    try {
      const result = await testProviderConnection(form.capabilities[0] ?? 'llm', slugOf(choice, form), testBodyOf(choice, form), SYSTEM_TENANT_ID);
      if (run !== testRun.current) return;
      const next = classifyProbe(result);
      setProbe(result);
      setVerdict(next);
      if (next.state === 'connected') {
        // Nothing is pre-selected, and a second test keeps what the admin already chose (F-8).
        setPicks((previous) =>
          next.models.map((id) => {
            const kept = previous.find((pick) => pick.wireModelId === id);
            return {
              wireModelId: id,
              selected: kept?.selected ?? false,
              service: kept?.service ?? form.capabilities[0] ?? 'llm',
              contextLength: kept?.contextLength || (result.discoveredCapabilities?.[id]?.contextLength ? String(result.discoveredCapabilities[id]!.contextLength) : ''),
            };
          }),
        );
        setStep(3);
      }
    } catch (error) {
      if (run !== testRun.current) return;
      setVerdict({ state: 'unreachable', message: errorText(error) });
    } finally {
      if (run === testRun.current) setTesting(false);
    }
  }

  async function save(withModels: boolean) {
    if (!choice) return;
    setSaving(true);
    const slug = slugOf(choice, form);
    const body = upsertBodyOf(choice, form);
    const connectionIds = new Map<string, string>();
    try {
      for (const service of form.capabilities) {
        // A vendor account has one row per capability that may already exist ("Not tested"); a
        // self-hosted provider is always a CREATE, so a taken slug is a 409 rather than an overwrite.
        let etag: string | null = null;
        if (choice.kind === 'cloud') {
          const current = await getProviderConnection(service, slug, SYSTEM_TENANT_ID);
          etag = current.data.version > 0 ? current.etag : null;
        }
        const { data } = await putProviderConnection(service, slug, body, etag, SYSTEM_TENANT_ID);
        if (data.id) connectionIds.set(service, data.id);
      }
    } catch (error) {
      setSaving(false);
      const suggested = suggestedSlugOf(error);
      if (gatewayErrorCode(error) === 'CONNECTION_SLUG_TAKEN' && suggested) {
        setSlugClash({ slug, suggestedSlug: suggested });
        setStep(1);
        return;
      }
      toast.error(`Couldn’t register ${displayName}. ${errorText(error)}`);
      return;
    }

    let registered = 0;
    const failures: string[] = [];
    if (withModels && choice.kind === 'self-hosted') {
      for (const [service, models] of registerEntriesByService(picks, plansMode === 'plans' ? plans : [])) {
        const connectionId = connectionIds.get(service);
        if (!connectionId) {
          failures.push(`${models.map((model) => model.wireModelId).join(', ')}: the provider was saved without an id to register them on.`);
          continue;
        }
        try {
          const result = await registerModelsFromProvider({ connectionId, models });
          registered += result.models.length;
        } catch (error) {
          failures.push(`${models.map((model) => model.wireModelId).join(', ')}: ${errorText(error)}`);
        }
      }
    }
    void queryClient.invalidateQueries({ queryKey: providerConnectionKeys.tenant(SYSTEM_TENANT_ID) });
    void queryClient.invalidateQueries({ queryKey: MODEL_CATALOGUE_QUERY_KEY });
    setSaving(false);
    setDone({ registered, failures });
    toast.success(`${displayName} is registered.`);
  }

  const selectedPicks = picks.filter((pick) => pick.selected).length;
  const pickProblem = choice?.kind === 'self-hosted' ? picksProblem(choice.type, picks) : null;
  const summaries = [
    choice ? `${label} · ${choice.kind === 'cloud' ? 'Cloud' : 'Self-hosted'}` : null,
    choice ? `${displayName} · ${choice.kind === 'self-hosted' && form.authMode === 'none' ? 'no key' : 'API key'}` : null,
    verdict?.state === 'connected' ? `${verdict.models.length} models found` : verdict ? 'Tested' : 'Not tested',
  ];

  let actions: React.ReactNode = null;
  let hint = '';
  if (!done) {
    if (step === 0) {
      hint = choice ? `${label} selected` : 'Choose a type to continue';
      actions = (
        <Button disabled={!choice} onClick={() => setStep(1)}>
          Continue
        </Button>
      );
    } else if (step === 1) {
      actions = (
        <>
          <Button variant="ghost" onClick={() => validate() && setConfirmUntested(true)}>
            Save without testing
          </Button>
          <Button onClick={() => validate() && void runTest()}>Test connection</Button>
        </>
      );
    } else if (step === 3) {
      hint = pickProblem ?? '';
      actions = (
        <>
          <Button variant="ghost" disabled={saving} onClick={() => void save(false)}>
            {saving ? <Spinner /> : null}
            Register provider only
          </Button>
          {choice?.kind === 'self-hosted' && selectedPicks > 0 ? (
            <Button disabled={saving || pickProblem !== null} onClick={() => void save(true)}>
              {saving ? <Spinner /> : null}
              Register provider and {selectedPicks} {selectedPicks === 1 ? 'model' : 'models'}
            </Button>
          ) : null}
        </>
      );
    }
  }

  return (
    <ScreenTemplate
      header={
        <PageHeader
          title="Register provider"
          meta={<span>Add an endpoint or vendor account. Models you register from it are built-in for every tenant unless you limit them to plans.</span>}
          actions={
            <Button asChild variant="outline" size="sm">
              <Link href="/ai-providers">{done ? 'Close' : 'Cancel'}</Link>
            </Button>
          }
        />
      }
      toolbar={done ? undefined : <Stepper step={step} summaries={summaries} />}
      footer={<StatusFooter start={<span>{done ? 'Registered' : `Step ${step + 1} of 4 · ${['Type', 'Connect', 'Test and discover', 'Register models'][step]}`}</span>} end={done ? undefined : <span>Entries are kept when you go back</span>} />}
    >
      <div className="flex flex-col gap-6">
        {done && choice ? (
          <DoneStep name={displayName} slug={slugOf(choice, form)} choice={choice} registered={done.registered} failures={done.failures} />
        ) : (
          <>
            {step === 0 ? <TypeStep choice={choice} onChoose={choose} selfHostedTypes={engineTypes} enginesError={engines.isError} /> : null}
            {step === 1 && choice ? (
              <ConnectStep
                choice={choice}
                form={form}
                onChange={change}
                errors={errors}
                slugClash={slugClash}
                onUseSuggestedSlug={() => {
                  if (!slugClash) return;
                  change({ slug: slugClash.suggestedSlug, slugTouched: true });
                }}
              />
            ) : null}
            {step === 2 && choice ? (
              <TestStep
                label={displayName}
                baseUrl={form.baseUrl}
                verdict={verdict}
                testing={testing}
                apiKey={form.apiKey}
                onApiKeyChange={(apiKey) => change({ apiKey })}
                onRetest={() => void runTest()}
                onEditDetails={() => setStep(1)}
                onSaveUntested={() => setConfirmUntested(true)}
                onCancelTest={() => {
                  testRun.current += 1;
                  setTesting(false);
                  setStep(1);
                }}
                typed={typed}
                onTypedChange={setTyped}
                onContinueTyped={() => {
                  setPicks(typed.map((model) => ({ wireModelId: model.id, selected: true, service: form.capabilities[0] ?? 'llm', contextLength: model.contextLength })));
                  setStep(3);
                }}
              />
            ) : null}
            {step === 3 && choice ? (
              <ModelsStep
                choice={choice}
                label={displayName}
                verdict={verdict}
                picks={picks}
                onPicksChange={setPicks}
                capabilities={form.capabilities}
                plansMode={plansMode}
                onPlansModeChange={setPlansMode}
                plans={plans}
                onPlansChange={setPlans}
                onRetest={() => void runTest()}
              />
            ) : null}
            {step > 0 || actions ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <div>
                  {step > 0 && step !== 2 ? (
                    <Button variant="outline" onClick={() => setStep(step === 3 ? 1 : ((step - 1) as Step))}>
                      Back
                    </Button>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {hint ? (
                    <span className="text-muted-foreground text-xs" aria-live="polite">
                      {hint}
                    </span>
                  ) : null}
                  {actions}
                </div>
              </div>
            ) : null}
          </>
        )}
        {probe?.discoveredModels && step === 3 && choice?.kind === 'self-hosted' ? (
          <p className="text-muted-foreground text-xs">{probe.discoveredModels.length} models listed by the provider.</p>
        ) : null}
      </div>

      <AlertDialog open={confirmUntested} onOpenChange={setConfirmUntested}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Save {displayName} without testing?</AlertDialogTitle>
            <AlertDialogDescription>
              It is saved as Not tested and no models are registered. You can test it and register models from its page at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmUntested(false);
                void save(false);
              }}
            >
              Save untested
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ScreenTemplate>
  );
}
