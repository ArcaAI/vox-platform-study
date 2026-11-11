'use client';

/**
 * TASK-1178 AC-6/7/8 (C-5 seam `scaling/service-scaling-tab`) — the service sheet's Scaling tab:
 * Manual | Autoscale, the autoscale policy editor (saved to `vllm.autoscale`, validated like C-4),
 * the "no autoscaler" banner, the recommendation, and manual replicas per card. No scaler runs
 * (OD-3): the policy only drives the recommendation; replicas change only when applied here.
 */

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { IconInfoCircle } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { toastResidencyError } from '@/shared/residency';
import { usePutVllmAutoscale, useVllmAutoscale, validateAutoscalePolicy, type AutoscaleField } from '../../api/autoscale';
import { vllmPoolOf, type AutoscaleMode, type AutoscalePolicy, type AutoscaleSignalName, type AutoscaleView, type ServiceRow } from '../../api/workspace-types';
import { formatGiB } from '../vllm-residency-display';
import { ReplicaEditor } from './replica-editor';

export interface ServiceScalingTabProps {
  service: ServiceRow;
}

export const SIGNAL_LABEL: Record<AutoscaleSignalName, string> = {
  final_text_p95: 'Final-text p95 latency',
  rps_per_replica: 'Requests per second per replica',
  queue_depth: 'Engine queue depth',
};
const SIGNAL_UNIT: Record<AutoscaleSignalName, string> = { final_text_p95: 's', rps_per_replica: 'req/s', queue_depth: 'requests' };
const ACTION_TITLE = { scale_up: 'Scale up recommended', scale_down: 'Scale down recommended', none: 'No change recommended' } as const;

export const NO_SCALER =
  'No autoscaler runs on this cluster. The policy is saved and drives recommendations; replicas change only when you apply them.';

export function ServiceScalingTab({ service }: ServiceScalingTabProps) {
  const pool = vllmPoolOf(service.key);
  if (pool === null) {
    const replicas = service.replicas ? `${service.replicas.ready} of ${service.replicas.desired} replicas ready` : 'Replicas unknown';
    return (
      <div data-slot="service-scaling-tab" className="flex flex-col gap-2 text-sm">
        <p>{`Scaling is set per vLLM pool. ${service.name} keeps the replicas its deployment declares.`}</p>
        <p className="text-muted-foreground">{replicas}</p>
      </div>
    );
  }
  return <PoolScaling pool={pool} service={service} />;
}

function PoolScaling({ pool, service }: { pool: string; service: ServiceRow }) {
  const autoscale = useVllmAutoscale(pool);
  return (
    <div data-slot="service-scaling-tab" className="flex flex-col gap-6">
      <Alert>
        <IconInfoCircle aria-hidden />
        <AlertTitle className="flex items-center gap-2">
          Autoscale policy <Badge variant="outline">Not enforced</Badge>
        </AlertTitle>
        <AlertDescription>{NO_SCALER}</AlertDescription>
      </Alert>
      {autoscale.isPending ? (
        <div aria-busy="true" className="flex flex-col gap-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : autoscale.isError || !autoscale.data ? (
        <p role="alert" className="text-destructive text-sm">
          The autoscale policy could not be read.
        </p>
      ) : (
        <>
          <Recommendation view={autoscale.data} />
          <PolicyForm key={JSON.stringify(autoscale.data.policy)} pool={pool} view={autoscale.data} service={service} />
        </>
      )}
      <ReplicaEditor pool={pool} />
    </div>
  );
}

function Recommendation({ view }: { view: AutoscaleView }) {
  const { recommendation: rec, signal } = view;
  return (
    <Card data-testid="autoscale-recommendation" className="gap-2 p-4">
      <p className="text-sm font-medium">{ACTION_TITLE[rec.action]}</p>
      <p className="text-sm">
        <span className="font-mono">{`Asks for ${rec.replicas} replicas`}</span>
        <span className="text-muted-foreground"> · </span>
        <span className="font-mono">{`${rec.fitReplicas} fit now`}</span>
      </p>
      {signal.value !== null ? (
        <p className="text-muted-foreground text-sm">
          {`${SIGNAL_LABEL[signal.name]} now `}
          <span className="text-foreground font-mono">{`${signal.value} ${signal.unit}`}</span>
          {signal.aboveTargetSeconds !== null && signal.aboveTargetSeconds > 0 ? ` · above target for ${Math.round(signal.aboveTargetSeconds / 60)} min` : null}
        </p>
      ) : null}
      {rec.cardHint ? <p className="text-sm">{`Add a replica on GPU ${rec.cardHint.index} (${formatGiB(rec.cardHint.freeMiB / 1024)} GiB free)`}</p> : null}
      <p className="text-muted-foreground text-sm">{rec.reason}</p>
    </Card>
  );
}

interface FormValues {
  mode: AutoscaleMode;
  min: string;
  max: string;
  signal: AutoscaleSignalName;
  target: string;
  upMin: string;
  downMin: string;
}

const minutes = (seconds: number) => String(Number((seconds / 60).toFixed(2)));

function initialValues(policy: AutoscalePolicy | null, service: ServiceRow): FormValues {
  if (policy) {
    return {
      mode: policy.mode,
      min: String(policy.minReplicas),
      max: String(policy.maxReplicas),
      signal: policy.signal,
      target: String(policy.target),
      upMin: minutes(policy.scaleUpAfterSeconds),
      downMin: minutes(policy.scaleDownAfterSeconds),
    };
  }
  // No saved policy: a starting point for the form only — nothing is stored until Save.
  const desired = Math.max(1, service.replicas?.desired ?? 1);
  return { mode: 'manual', min: '1', max: String(desired), signal: 'final_text_p95', target: '1', upMin: '2', downMin: '15' };
}

function toPolicy(v: FormValues): AutoscalePolicy {
  const num = (s: string) => (s.trim() === '' ? Number.NaN : Number(s));
  return {
    mode: v.mode,
    minReplicas: num(v.min),
    maxReplicas: num(v.max),
    signal: v.signal,
    target: num(v.target),
    scaleUpAfterSeconds: Math.round(num(v.upMin) * 60),
    scaleDownAfterSeconds: Math.round(num(v.downMin) * 60),
  };
}

function PolicyForm({ pool, view, service }: { pool: string; view: AutoscaleView; service: ServiceRow }) {
  const uid = useId();
  const put = usePutVllmAutoscale();
  const [values, setValues] = useState<FormValues>(() => initialValues(view.policy, service));
  const [reason, setReason] = useState('');
  const [serverError, setServerError] = useState<string | null>(null);

  const policy = toPolicy(values);
  const errors = validateAutoscalePolicy(policy);
  const valid = Object.keys(errors).length === 0;
  const why = reason.trim();
  const field = (s: string) => `${uid}-${s}`;

  function set<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setServerError(null);
    setValues((v) => ({ ...v, [key]: value }));
  }

  async function save() {
    setServerError(null);
    try {
      await put.mutateAsync({ pool, body: { ...policy, reason: why } });
      toast.success(`Autoscale policy saved for vLLM · ${pool}.`);
      setReason('');
    } catch (error) {
      const details = (error as { details?: { code?: unknown; message?: unknown } } | null)?.details;
      if (details?.code === 'AUTOSCALE_POLICY_INVALID' && typeof details.message === 'string') setServerError(details.message);
      else toastResidencyError(error, `Couldn't save the autoscale policy of vLLM · ${pool}`);
    }
  }

  const numberField = (key: 'min' | 'max' | 'target' | 'upMin' | 'downMin', error: AutoscaleField, label: string, props: { step: string; min: number; max?: number }) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={field(key)}>{label}</Label>
      <Input
        id={field(key)}
        type="number"
        inputMode="decimal"
        {...props}
        value={values[key]}
        onChange={(e) => set(key, e.target.value)}
        disabled={put.isPending}
        aria-invalid={errors[error] ? true : undefined}
        aria-describedby={errors[error] ? field(`${key}-error`) : undefined}
      />
      {errors[error] ? (
        <p id={field(`${key}-error`)} className="text-destructive text-sm">
          {errors[error]}
        </p>
      ) : null}
    </div>
  );

  return (
    <section aria-labelledby={field('heading')} className="flex flex-col gap-4">
      <div>
        <h3 id={field('heading')} className="text-sm font-medium">
          Scaling mode
        </h3>
        <p className="text-muted-foreground text-sm">Manual keeps the replicas you set. Autoscale saves a policy that drives the recommendation.</p>
      </div>
      <RadioGroup value={values.mode} onValueChange={(mode) => set('mode', mode as AutoscaleMode)} aria-label="Scaling mode" className="flex flex-wrap gap-6">
        {(['manual', 'autoscale'] as const).map((mode) => (
          <div key={mode} className="flex items-center gap-2">
            <RadioGroupItem id={field(`mode-${mode}`)} value={mode} disabled={put.isPending} />
            <Label htmlFor={field(`mode-${mode}`)} className="font-normal">
              {mode === 'manual' ? 'Manual' : 'Autoscale'}
            </Label>
          </div>
        ))}
      </RadioGroup>

      {values.mode === 'autoscale' ? (
        <fieldset className="grid gap-4 sm:grid-cols-2" disabled={put.isPending}>
          <legend className="sr-only">Policy</legend>
          {numberField('min', 'minReplicas', 'Min replicas', { step: '1', min: 0, max: 16 })}
          {numberField('max', 'maxReplicas', 'Max replicas', { step: '1', min: 0, max: 16 })}
          <div className="flex flex-col gap-2">
            <Label htmlFor={field('signal')}>Signal</Label>
            <NativeSelect id={field('signal')} value={values.signal} onChange={(e) => set('signal', e.target.value as AutoscaleSignalName)}>
              {(Object.keys(SIGNAL_LABEL) as AutoscaleSignalName[]).map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {SIGNAL_LABEL[name]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {numberField('target', 'target', `Target (${SIGNAL_UNIT[values.signal]})`, { step: 'any', min: 0 })}
          {numberField('upMin', 'scaleUpAfterSeconds', 'Scale up after (min above target)', { step: 'any', min: 0.5, max: 60 })}
          {numberField('downMin', 'scaleDownAfterSeconds', 'Scale down after (min below target)', { step: 'any', min: 0.5, max: 60 })}
        </fieldset>
      ) : null}

      {serverError ? (
        <p role="alert" className="text-destructive text-sm">
          {serverError} <span className="text-muted-foreground font-mono text-xs">AUTOSCALE_POLICY_INVALID</span>
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        <Label htmlFor={field('reason')}>Reason for the policy (required)</Label>
        <Textarea id={field('reason')} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} disabled={put.isPending} aria-describedby={field('reason-hint')} />
        <p id={field('reason-hint')} className="text-muted-foreground text-sm">
          Saved as the vllm.autoscale platform setting and audited. A scaler installed later reads the same policy.
        </p>
      </div>
      <div className="flex justify-end">
        <Button disabled={!valid || why === '' || put.isPending} onClick={() => void save()}>
          {put.isPending ? <Spinner /> : null}
          Save policy
        </Button>
      </div>
    </section>
  );
}
