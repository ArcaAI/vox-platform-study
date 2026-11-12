'use client';

/**
 * TASK-1178 AC-4 (C-5 seam `new-instance/new-instance-sheet`) — New vLLM instance in four steps:
 * Model → Service → Placement & reservation → Review (reason required), then the placement
 * lifecycle. Every write is an existing route: `PUT vllm/pools/:pool` (a new pool), the model pin
 * (`POST vllm/load`, declarative) and `PUT vllm/placement` (one merge request). Nothing changes
 * until Review.
 */

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { IconCheck } from '@tabler/icons-react';
import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup } from '@arcaai/ui/components/shadcn/radio-group';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { toastResidencyError } from '@/shared/residency';
import { useApplyVllmPlacement, useLoadVllmModel, usePutVllmPool, useVllmPlacement, useVllmResidency } from '../../api';
import type { VllmPlacementConfig, VllmPlacementInstance, VllmPlacementRequest, VllmPoolResidency } from '../../api/types';
import { kindLabel, servingKindOf, suggestedReservationGiB, useRegistryModels, vllmEligibility, weightsGiB } from '../../api/registry';
import { asVllmControlRefusal, type VllmControlRefusal } from '../vllm-control-display';
import { VllmControlRefusalAlert } from '../vllm-control-refusal';
import { VllmPlacementStatus } from '../vllm-placement-status';
import { formatGiB } from '../vllm-residency-display';
import { beforeAfter, cardFit, FitBadge, FitMeter, fitSentence } from './card-fit';
import { ChoiceOption } from './choice-option';

export interface NewInstanceSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pre-selected registry model slug (e.g. from the Models tab). */
  initialModel?: string;
  /** Pre-selected GPU card index (Overview's "Place instance here"); the Placement step starts on it. */
  initialCard?: number;
}

export function NewInstanceSheet({ open, onOpenChange, initialModel, initialCard }: NewInstanceSheetProps) {
  if (!open) return null;
  return <NewInstanceWizard initialModel={initialModel} initialCard={initialCard} onOpenChange={onOpenChange} />;
}

const POOL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NEW_POOL = '__new__';
const STEPS = ['Model', 'Service', 'Placement & reservation', 'Review'] as const;
type FormStep = 0 | 1 | 2 | 3;
type Step = FormStep | 'progress';

/** Adds `replicas` on `gpu` to a pool's instances (summing an instance already on that card). */
export function addInstance(instances: VllmPlacementInstance[], gpu: number, replicas: number): VllmPlacementInstance[] {
  if (!instances.some((i) => i.gpu === gpu)) return [...instances, { gpu, replicas }];
  return instances.map((i) => (i.gpu === gpu ? { gpu, replicas: i.replicas + replicas } : i));
}

function NewInstanceWizard({
  initialModel,
  initialCard,
  onOpenChange,
}: {
  initialModel?: string;
  initialCard?: number;
  onOpenChange: (open: boolean) => void;
}) {
  const onClose = () => onOpenChange(false);
  const uid = useId();
  const registry = useRegistryModels();
  const vllm = useVllmResidency();
  const placement = useVllmPlacement();
  const putPool = usePutVllmPool();
  const pin = useLoadVllmModel();
  const apply = useApplyVllmPlacement();

  const [step, setStep] = useState<Step>(0);
  const [slug, setSlug] = useState<string>(initialModel ?? '');
  const [poolChoice, setPoolChoice] = useState('');
  const [newPoolName, setNewPoolName] = useState('');
  const [reservation, setReservation] = useState('');
  const [replicas, setReplicas] = useState('1');
  // A card chosen before the wizard opened wins over the best-fit pre-selection in `goToPlacement`.
  const [gpu, setGpu] = useState(initialCard === undefined ? '' : String(initialCard));
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<VllmControlRefusal | null>(null);
  const [request, setRequest] = useState<VllmPlacementRequest | null>(null);

  const models = registry.data ?? [];
  const model = models.find((m) => m.slug === slug && vllmEligibility(m).ok) ?? null;
  const kind = model ? servingKindOf(model) : null;
  const pools = vllm.data?.pools ?? [];
  const existingPool = pools.find((p) => p.pool === poolChoice) ?? null;
  const creatingPool = poolChoice === NEW_POOL;
  const poolName = creatingPool ? newPoolName.trim() : poolChoice;
  const reservationGiB = existingPool ? existingPool.vramBudgetGiB : Number(reservation);
  const replicaCount = Number(replicas);
  const headroomGiB = vllm.data?.headroomGiB ?? 0;
  const cards = vllm.data?.cards ?? [];
  const suggested = model ? suggestedReservationGiB(model) : null;

  const validReplicas = reservationGiB > 0 && Number.isInteger(replicaCount) && replicaCount > 0;
  const delta = validReplicas ? reservationGiB * 1024 * replicaCount : 0;
  const fits = cards.map((card) => ({ card, fit: cardFit(card, headroomGiB, delta) }));
  const chosen = fits.find((f) => String(f.card.index) === gpu) ?? null;

  let poolNameError: string | null = null;
  if (creatingPool && newPoolName !== '') {
    if (!POOL_NAME.test(poolName)) poolNameError = 'Lowercase letters, digits and hyphens; starts with a letter or digit.';
    else if (pools.some((p) => p.pool === poolName)) poolNameError = 'A pool with this name exists; pick it above.';
  }
  const serviceMissing = creatingPool && poolName !== '' && placement.data !== undefined && !placement.data.servicePools.includes(poolName);
  const reservationError = !existingPool && reservation !== '' && !(Number(reservation) > 0) ? 'The reservation must be a number greater than 0.' : null;
  const replicasError = Number.isInteger(replicaCount) && replicaCount >= 1 && replicaCount <= 16 ? null : 'Replicas must be a whole number from 1 to 16.';

  const canContinue: Record<0 | 1 | 2, boolean> = {
    0: model !== null,
    1: existingPool !== null ? existingPool.acceptedKinds.includes(kind ?? '') : creatingPool && poolName !== '' && poolNameError === null,
    2: reservationGiB > 0 && !reservationError && !replicasError && chosen !== null && chosen.fit.verdict !== 'does-not-fit',
  };

  /** Prefills the reservation and pre-selects the card with the most memory left after it. */
  function goToPlacement() {
    const perReplica = existingPool?.vramBudgetGiB ?? (reservation !== '' ? Number(reservation) : (suggested?.gib ?? 0));
    if (!existingPool && reservation === '' && suggested) setReservation(String(suggested.gib));
    if (gpu === '') {
      const best = cards
        .map((card) => cardFit(card, headroomGiB, perReplica * 1024 * (replicaCount || 1)))
        .filter((f) => f.verdict === 'fits')
        .sort((a, b) => b.totalMiB - b.afterMiB - (a.totalMiB - a.afterMiB))[0];
      if (best) setGpu(String(best.index));
    }
    setStep(2);
  }

  async function create() {
    if (!model || !kind || !chosen || !placement.data) return;
    const why = reason.trim();
    setRefusal(null);
    try {
      if (creatingPool) {
        await putPool.mutateAsync({ pool: poolName, body: { acceptedKinds: [kind], vramBudgetGiB: reservationGiB, maxResidentEngines: 1, reason: why } });
      }
      if (!existingPool?.pins.includes(model.slug)) {
        await pin.mutateAsync({ modelRef: model.slug, pool: poolName, reason: why });
      }
      const current: VllmPlacementConfig = placement.data.placement;
      const next: VllmPlacementConfig = { ...current, [poolName]: { instances: addInstance(current[poolName]?.instances ?? [], chosen.card.index, replicaCount) } };
      const response = await apply.mutateAsync({ placement: next, reason: why });
      setRequest(response.request);
      toast.success(response.outcome === 'unchanged' ? 'The deployment repo already holds this placement.' : `Placement request opened for vLLM · ${poolName}.`);
      setStep('progress');
    } catch (error) {
      const named = asVllmControlRefusal(error, model.slug);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't create vLLM · ${poolName}`);
    }
  }

  const pending = putPool.isPending || pin.isPending || apply.isPending;
  const field = (s: string) => `${uid}-${s}`;
  const loading = registry.isPending || vllm.isPending || placement.isPending;
  const liveRequest = placement.data?.request && request && placement.data.request.requestId === request.requestId ? placement.data.request : request;

  return (
    <DetailDrawer
      open
      onOpenChange={onOpenChange}
      title="New vLLM instance"
      meta={
        <div className="flex flex-col gap-2">
          <span>{step === 'progress' ? 'The placement request is running.' : 'Nothing changes until Review.'}</span>
        {step !== 'progress' ? (
          <ol aria-label="Steps" className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {STEPS.map((label, index) => (
              <li key={label} aria-current={index === step ? 'step' : undefined} className={cn('flex items-center gap-1.5', index !== step && 'text-muted-foreground')}>
                {index < step ? <IconCheck aria-hidden className="size-3.5" /> : <span className="font-mono text-xs">{index + 1}</span>}
                {label}
              </li>
            ))}
          </ol>
        ) : null}
        </div>
      }
      footer={
        <div className="flex flex-row flex-wrap justify-end gap-2">
        {step === 'progress' ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            {step === 0 ? (
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
            ) : (
              <Button variant="outline" disabled={pending} onClick={() => setStep((step - 1) as FormStep)}>
                Back
              </Button>
            )}
            {step === 3 ? (
              <Button disabled={reason.trim() === '' || pending} onClick={() => void create()}>
                {pending ? <Spinner /> : null}
                Create instance
              </Button>
            ) : (
              <Button disabled={loading || !canContinue[step]} onClick={() => (step === 1 ? goToPlacement() : setStep((step + 1) as FormStep))}>
                Continue
              </Button>
            )}
          </>
        )}
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {loading ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : step === 0 ? (
          <section aria-labelledby={field('s0')} className="flex flex-col gap-3">
            <StepHeading id={field('s0')} title="Choose a model" hint="From the Model registry. Only published models vLLM can serve can be picked." />
            {models.length === 0 ? <p className="text-muted-foreground text-sm">The Model registry has no models.</p> : null}
            <RadioGroup value={model ? slug : ''} onValueChange={setSlug} aria-label="Registry model" className="gap-2">
              {[...models]
                .sort((a, b) => Number(vllmEligibility(b).ok) - Number(vllmEligibility(a).ok))
                .map((m) => {
                  const eligibility = vllmEligibility(m);
                  const weights = weightsGiB(m);
                  return (
                    <ChoiceOption
                      key={m.id}
                      id={field(`m-${m.slug}`)}
                      value={m.slug}
                      disabled={!eligibility.ok}
                      testId={`registry-model-${m.slug}`}
                      label={<span className="font-mono">{m.slug}</span>}
                      aside={<Badge variant="outline">{eligibility.badge}</Badge>}
                    >
                      <span>{[kindLabel(servingKindOf(m)), weights !== null ? `${formatGiB(weights)} GiB weights` : null].filter(Boolean).join(' · ')}</span>
                      {eligibility.reason ? (
                        <span>
                          {eligibility.reason} {eligibility.hint ? <span className="text-foreground">{`${eligibility.hint}.`}</span> : null}
                        </span>
                      ) : null}
                    </ChoiceOption>
                  );
                })}
            </RadioGroup>
          </section>
        ) : step === 1 && model && kind ? (
          <section aria-labelledby={field('s1')} className="flex flex-col gap-3">
            <StepHeading id={field('s1')} title="Choose the service" hint="A vLLM pool serves the tasks it accepts. Add the model to a pool or start a new one." />
            <RadioGroup value={poolChoice} onValueChange={setPoolChoice} aria-label={`Where ${model.slug} runs`} className="gap-2">
              {pools.map((pool) => (
                <PoolOption key={pool.pool} id={field(`p-${pool.pool}`)} pool={pool} kind={kind} slug={model.slug} />
              ))}
              <ChoiceOption id={field('p-new')} value={NEW_POOL} label="New pool">
                <span>Starts a new vLLM instance with its own reservation.</span>
              </ChoiceOption>
            </RadioGroup>
            {creatingPool ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={field('pool-name')}>Pool name</Label>
                <Input
                  id={field('pool-name')}
                  value={newPoolName}
                  onChange={(e) => setNewPoolName(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                  aria-invalid={poolNameError ? true : undefined}
                  aria-describedby={field('pool-name-hint')}
                />
                <p id={field('pool-name-hint')} className={poolNameError ? 'text-destructive text-sm' : 'text-muted-foreground text-sm'}>
                  {poolNameError ??
                    (serviceMissing
                      ? `The deployment repo has no Service hope-vllm-${poolName} yet; placement is refused until it is added.`
                      : `Shown as vLLM · ${poolName || '<name>'}. Serves ${kindLabel(kind)}, inferred from ${model.slug}.`)}
                </p>
              </div>
            ) : null}
          </section>
        ) : step === 2 && model ? (
          <section aria-labelledby={field('s2')} className="flex flex-col gap-4">
            <StepHeading id={field('s2')} title="Placement & reservation" hint="Each replica reserves its memory on one card. Before → after shows the reservation added." />
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor={field('reservation')} className="flex items-center gap-2">
                  VRAM reserved per replica (GiB)
                  {!existingPool && suggested?.estimated ? <Badge variant="outline">Estimated</Badge> : null}
                </Label>
                <Input
                  id={field('reservation')}
                  type="number"
                  min={0}
                  step="any"
                  inputMode="decimal"
                  value={existingPool ? String(existingPool.vramBudgetGiB) : reservation}
                  disabled={existingPool !== null}
                  onChange={(e) => setReservation(e.target.value)}
                  aria-invalid={reservationError ? true : undefined}
                  aria-describedby={field('reservation-hint')}
                />
                <p id={field('reservation-hint')} className={reservationError ? 'text-destructive text-sm' : 'text-muted-foreground text-sm'}>
                  {reservationError ?? (existingPool ? `The budget of pool ${existingPool.pool}.` : 'Suggested from the registry serving facts or the weights.')}
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={field('replicas')}>Replicas</Label>
                <Input
                  id={field('replicas')}
                  type="number"
                  min={1}
                  max={16}
                  step={1}
                  inputMode="numeric"
                  value={replicas}
                  onChange={(e) => setReplicas(e.target.value)}
                  aria-invalid={replicasError ? true : undefined}
                  aria-describedby={replicasError ? field('replicas-error') : undefined}
                />
                {replicasError ? (
                  <p id={field('replicas-error')} className="text-destructive text-sm">
                    {replicasError}
                  </p>
                ) : null}
              </div>
            </div>
            {cards.length === 0 ? (
              <p className="text-muted-foreground text-sm">No GPU card is reported (DCGM and replica heartbeats are silent), so nothing can be placed.</p>
            ) : (
              <RadioGroup value={gpu} onValueChange={setGpu} aria-label="Card for the replicas" className="gap-2">
                {fits.map(({ card, fit }) => (
                  <ChoiceOption
                    key={card.index}
                    id={field(`gpu-${card.index}`)}
                    value={String(card.index)}
                    disabled={fit.verdict === 'does-not-fit'}
                    testId={`fit-card-${card.index}`}
                    label={`GPU ${card.index} · ${card.name}`}
                    aside={<FitBadge verdict={fit.verdict} />}
                  >
                    <span className="font-mono">{beforeAfter(fit)}</span>
                    <FitMeter fit={fit} />
                    <span>{fitSentence(fit)}</span>
                  </ChoiceOption>
                ))}
              </RadioGroup>
            )}
          </section>
        ) : step === 3 && model && kind && chosen ? (
          <section aria-labelledby={field('s3')} className="flex flex-col gap-4">
            <StepHeading id={field('s3')} title="Review" hint="Check the request, then give a reason. Placement is a merge request, not an instant change." />
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">Model</dt>
              <dd className="font-mono break-all">{model.slug}</dd>
              <dt className="text-muted-foreground">Service</dt>
              <dd>{`vLLM · ${poolName}${creatingPool ? ' (new pool)' : ''}`}</dd>
              <dt className="text-muted-foreground">Task</dt>
              <dd>{kindLabel(kind)}</dd>
              <dt className="text-muted-foreground">Placement</dt>
              <dd>{`GPU ${chosen.card.index} · ${chosen.card.name}`}</dd>
              <dt className="text-muted-foreground">Replicas</dt>
              <dd className="font-mono">{replicaCount}</dd>
              <dt className="text-muted-foreground">VRAM reserved</dt>
              <dd className="font-mono">{`${formatGiB(reservationGiB)} GiB per replica`}</dd>
              <dt className="text-muted-foreground">{`GPU ${chosen.card.index} after`}</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{beforeAfter(chosen.fit)}</span>
                <FitBadge verdict={chosen.fit.verdict} />
              </dd>
            </dl>
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-medium">What happens</p>
              <ul className="text-muted-foreground list-disc pl-5">
                {creatingPool ? <li>{`Saves pool ${poolName} in vllm.pools.`}</li> : null}
                {existingPool?.pins.includes(model.slug) ? null : <li>{`Pins ${model.slug} on the pool.`}</li>}
                <li>Opens a merge request on the deployment repository.</li>
                <li>Argo syncs the cluster after the merge; the model then loads. Progress shows here and on Operations.</li>
              </ul>
            </div>
            {refusal ? <VllmControlRefusalAlert refusal={refusal} /> : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor={field('reason')}>Reason (required)</Label>
              <Textarea id={field('reason')} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} disabled={pending} aria-describedby={field('reason-hint')} />
              <p id={field('reason-hint')} className="text-muted-foreground text-sm">
                Saved with the request and on the merge request.
              </p>
            </div>
          </section>
        ) : step === 'progress' && placement.data ? (
          liveRequest === null ? (
            <p className="text-sm">The deployment repo already holds this placement; nothing was committed.</p>
          ) : (
            <div className="flex flex-col gap-3">
              <VllmPlacementStatus view={{ ...placement.data, request: liveRequest }} onRefresh={() => void placement.refetch()} refreshing={placement.isFetching} />
              <p className="text-muted-foreground text-sm">You can close this; Operations keeps tracking the request.</p>
            </div>
          )
        ) : null}
      </div>

    </DetailDrawer>
  );
}

function StepHeading({ id, title, hint }: { id: string; title: string; hint: string }) {
  return (
    <div>
      <h3 id={id} className="text-sm font-medium">
        {title}
      </h3>
      <p className="text-muted-foreground text-sm">{hint}</p>
    </div>
  );
}

function PoolOption({ id, pool, kind, slug }: { id: string; pool: VllmPoolResidency; kind: string; slug: string }) {
  const accepts = pool.acceptedKinds.includes(kind);
  const serves = pool.acceptedKinds.map(kindLabel).join(', ');
  return (
    <ChoiceOption id={id} value={pool.pool} disabled={!accepts} label={`vLLM · ${pool.pool}`} aside={accepts ? null : <Badge variant="outline">Not available</Badge>}>
      <span>{`${serves} · ${formatGiB(pool.vramBudgetGiB)} GiB per replica · ${pool.replicas.length} running`}</span>
      {accepts ? null : <span>{`${slug} is a ${kindLabel(kind)} model; ${pool.pool} serves ${serves} only.`}</span>}
    </ChoiceOption>
  );
}
