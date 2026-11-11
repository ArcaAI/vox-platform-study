'use client';

/**
 * TASK-1178 AC-9 (C-5 seam `attach/attach-model-sheet`) — attach a compatible registry model to a
 * service that loads models (vLLM pool, LM Studio, Ollama, tts, nlp). The fit check runs first —
 * the residency dry run (`POST load/preview`) for a residency service, the pool budget per replica
 * for a vLLM pool — then the existing load path: keep policy + `POST load`, or `POST vllm/load`
 * (which pins the model on the pool).
 */

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup } from '@arcaai/ui/components/shadcn/radio-group';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@arcaai/ui/components/shadcn/sheet';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { toastResidencyError } from '@/shared/residency';
import {
  useLoadPreview,
  useLoadResidencyModel,
  useLoadVllmModel,
  useModelResidencyCatalogue,
  useSaveResidencyPolicy,
  useVllmResidency,
  type ModelResidencyCatalogueResponse,
} from '../../api';
import type { ResidencyPolicyClass } from '../../api/types';
import {
  attachEligibility,
  engineGiB,
  residencyServiceFor,
  servedByFor,
  servingKindOf,
  useRegistryModels,
  weightsGiB,
  type RegistryModel,
} from '../../api/registry';
import { useModelResidencyServices } from '../../api/services';
import { vllmPoolOf, type ServiceKey } from '../../api/workspace-types';
import { asVllmControlRefusal, type VllmControlRefusal } from '../vllm-control-display';
import { VllmControlRefusalAlert } from '../vllm-control-refusal';
import { formatGiB } from '../vllm-residency-display';
import { FIT_LABEL, FitBadge, type FitVerdict } from '../new-instance/card-fit';
import { ChoiceOption } from '../new-instance/choice-option';
import { serviceName } from '../release/release-dialogs';

export interface AttachModelSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serviceKey: ServiceKey | null;
}

export function AttachModelSheet({ open, onOpenChange, serviceKey }: AttachModelSheetProps) {
  return (
    <Sheet open={open && serviceKey !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        {open && serviceKey ? <AttachForm serviceKey={serviceKey} onClose={() => onOpenChange(false)} /> : null}
      </SheetContent>
    </Sheet>
  );
}

const KEEP: { value: ResidencyPolicyClass; label: string; hint: string }[] = [
  { value: 'PINNED', label: 'Always loaded', hint: 'Never unloaded by the controller.' },
  { value: 'WARM', label: 'Keep warm', hint: 'Unloads after it has been idle.' },
  { value: 'ON_DEMAND', label: 'Load when needed', hint: 'Unloaded first when memory is needed.' },
];

const GiB = 1024 ** 3;

/** The explicit keep-policy row a model already has on a residency service, so attach updates it rather than creating a second. */
function existingPolicy(catalogue: ModelResidencyCatalogueResponse | undefined, service: string, aiModelId: string) {
  const row = catalogue?.services.find((group) => group.service === service)?.models.find((m) => m.aiModelId === aiModelId);
  const policy = row?.keepPolicy;
  return policy?.policyId && policy.policyVersion !== null ? { policyId: policy.policyId, policyVersion: policy.policyVersion } : null;
}

function AttachForm({ serviceKey, onClose }: { serviceKey: ServiceKey; onClose: () => void }) {
  const uid = useId();
  const pool = vllmPoolOf(serviceKey);
  const family = servedByFor(serviceKey);
  const services = useModelResidencyServices();
  const registry = useRegistryModels();
  const vllm = useVllmResidency(false, pool !== null);
  const preview = useLoadPreview();
  const catalogue = useModelResidencyCatalogue();
  const savePolicy = useSaveResidencyPolicy();
  const load = useLoadResidencyModel();
  const loadVllm = useLoadVllmModel();

  const [slug, setSlug] = useState('');
  const [keep, setKeep] = useState<ResidencyPolicyClass>('ON_DEMAND');
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<VllmControlRefusal | null>(null);

  const rows = services.data?.data ?? [];
  const row = rows.find((r) => r.key === serviceKey) ?? null;
  const name = serviceName(serviceKey, rows);
  const poolRow = pool ? (vllm.data?.pools.find((p) => p.pool === pool) ?? null) : null;
  const acceptedKinds = poolRow?.acceptedKinds ?? null;
  const attached = new Set((row?.models ?? []).map((m) => m.modelKey));
  const candidates = (registry.data ?? []).filter(
    (m) => m.servedBy === family && (!pool || acceptedKinds === null || acceptedKinds.includes(servingKindOf(m))),
  );
  const model = candidates.find((m) => m.slug === slug) ?? null;
  const service = residencyServiceFor(serviceKey);

  // The fit check: pool budget per replica (vLLM) or the residency dry run (everything else).
  let fit: { verdict: FitVerdict; line: string } | null = null;
  if (model && pool && poolRow) {
    const need = engineGiB(model);
    const resident = Math.max(0, ...poolRow.replicas.map((r) => r.residentGiB));
    if (need !== null) {
      const after = resident + need;
      fit = {
        verdict: after > poolRow.vramBudgetGiB ? 'does-not-fit' : 'fits',
        line: `${formatGiB(resident)} → ${formatGiB(after)} / ${formatGiB(poolRow.vramBudgetGiB)} GiB per replica (pool budget)`,
      };
    }
  } else if (model && !pool && preview.data && preview.data.modelRef === model.slug) {
    const p = preview.data;
    const need = p.needBytes !== null ? `needs ${formatGiB(p.needBytes / GiB)} GiB` : 'size unknown';
    const free = p.freeBytes !== null ? `${formatGiB(p.freeBytes / GiB)} GiB free${p.device ? ` on ${p.device}` : ''}` : null;
    const short = !p.fits && p.shortfallBytes > 0 ? `short by ${formatGiB(p.shortfallBytes / GiB)} GiB` : null;
    fit = { verdict: p.fits ? 'fits' : 'does-not-fit', line: [need, free, short].filter(Boolean).join(' · ') };
  }

  function pick(next: string) {
    setSlug(next);
    setRefusal(null);
    if (!pool) preview.mutate({ service, modelRef: next });
  }

  const pending = savePolicy.isPending || load.isPending || loadVllm.isPending;
  const why = reason.trim();
  // A residency service waits for the catalogue so an existing keep policy is updated, never duplicated.
  const ready = model !== null && fit?.verdict === 'fits' && why !== '' && !pending && (pool !== null || !catalogue.isPending);

  async function attach() {
    if (!model) return;
    setRefusal(null);
    try {
      if (pool) {
        await loadVllm.mutateAsync({ modelRef: model.slug, pool, reason: why });
      } else {
        const current = existingPolicy(catalogue.data, service, model.id);
        await savePolicy.mutateAsync({
          aiModelId: model.id,
          service,
          policyId: current?.policyId ?? null,
          policyVersion: current?.policyVersion ?? null,
          class: keep,
          idleTtlSeconds: null,
        });
        await load.mutateAsync({ service, modelRef: model.slug, pin: keep === 'PINNED', reason: why });
      }
      toast.success(`Loading ${model.slug} on ${name}.`);
      onClose();
    } catch (error) {
      const named = asVllmControlRefusal(error, model.slug);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't attach ${model.slug} to ${name}`);
    }
  }

  const loading = services.isPending || registry.isPending || (pool !== null && vllm.isPending);
  const field = (s: string) => `${uid}-${s}`;

  return (
    <>
      <SheetHeader className="shrink-0 border-b p-4">
        <SheetTitle>Attach model</SheetTitle>
        <SheetDescription>{`Add a registry model to ${name}. The fit check runs before anything loads.`}</SheetDescription>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {loading ? (
          <div aria-busy="true" className="flex flex-col gap-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : family === null || (row !== null && !row.controls.attach) ? (
          <p className="text-sm">{`${name} does not load models; there is nothing to attach.`}</p>
        ) : (
          <>
            <section aria-labelledby={field('models')} className="flex flex-col gap-2">
              <h3 id={field('models')} className="text-sm font-medium">
                {`Registry models ${name} can run`}
              </h3>
              {candidates.length === 0 ? <p className="text-muted-foreground text-sm">The Model registry has no model this service can run.</p> : null}
              <RadioGroup value={slug} onValueChange={pick} aria-label="Model" className="gap-2">
                {candidates.map((m) => (
                  <ModelOption key={m.id} id={field(`m-${m.slug}`)} model={m} serviceKey={serviceKey} acceptedKinds={acceptedKinds} attached={attached.has(m.slug)} />
                ))}
              </RadioGroup>
            </section>

            {model ? (
              <section aria-labelledby={field('fit')} className="flex flex-col gap-2">
                <h3 id={field('fit')} className="text-sm font-medium">
                  Fit check
                </h3>
                <div data-testid="attach-fit" className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
                  {fit ? (
                    <>
                      <FitBadge verdict={fit.verdict} />
                      <span className="font-mono">{fit.line}</span>
                    </>
                  ) : preview.isPending ? (
                    <span className="text-muted-foreground flex items-center gap-2">
                      <Spinner /> Checking fit…
                    </span>
                  ) : preview.isError ? (
                    <span className="text-destructive">The fit check failed; nothing can be attached until it answers.</span>
                  ) : (
                    <span className="text-muted-foreground">{`${FIT_LABEL['does-not-fit']}: the model's size is unknown.`}</span>
                  )}
                </div>
              </section>
            ) : null}

            <section aria-labelledby={field('keep')} className="flex flex-col gap-2">
              <h3 id={field('keep')} className="text-sm font-medium">
                Keep policy
              </h3>
              {pool ? (
                <p className="text-muted-foreground text-sm">Pinned on the pool: every replica keeps it loaded until it is unloaded.</p>
              ) : (
                <RadioGroup value={keep} onValueChange={(v) => setKeep(v as ResidencyPolicyClass)} aria-label="Keep policy" className="gap-2">
                  {KEEP.map((k) => (
                    <ChoiceOption key={k.value} id={field(`k-${k.value}`)} value={k.value} label={k.label}>
                      <span>{k.hint}</span>
                    </ChoiceOption>
                  ))}
                </RadioGroup>
              )}
            </section>

            {refusal ? <VllmControlRefusalAlert refusal={refusal} /> : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor={field('reason')}>Reason (required)</Label>
              <Textarea id={field('reason')} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} disabled={pending} />
            </div>
          </>
        )}
      </div>
      <SheetFooter className="shrink-0 flex-row flex-wrap justify-end gap-2 border-t p-4">
        <Button variant="outline" disabled={pending} onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!ready} onClick={() => void attach()}>
          {pending ? <Spinner /> : null}
          Attach and load
        </Button>
      </SheetFooter>
    </>
  );
}

function ModelOption({ id, model, serviceKey, acceptedKinds, attached }: { id: string; model: RegistryModel; serviceKey: ServiceKey; acceptedKinds: string[] | null; attached: boolean }) {
  const eligibility = attachEligibility(model, serviceKey, acceptedKinds);
  const weights = weightsGiB(model);
  return (
    <ChoiceOption
      id={id}
      value={model.slug}
      disabled={attached || !eligibility.ok}
      testId={`attach-model-${model.slug}`}
      label={<span className="font-mono">{model.slug}</span>}
      aside={<Badge variant="outline">{attached ? 'Already attached' : eligibility.badge}</Badge>}
    >
      {weights !== null ? <span>{`${formatGiB(weights)} GiB weights`}</span> : null}
      {!attached && eligibility.reason ? <span>{`${eligibility.reason}${eligibility.hint ? ` ${eligibility.hint}.` : ''}`}</span> : null}
    </ChoiceOption>
  );
}
