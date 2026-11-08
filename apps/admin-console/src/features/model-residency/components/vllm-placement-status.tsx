import Link from 'next/link';
import { IconAlertTriangle, IconCheck, IconExternalLink, IconGitMerge, IconRefresh, IconX } from '@tabler/icons-react';
import { cn } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import type { VllmPlacementCredential, VllmPlacementRequest, VllmPlacementView } from '../api/types';
import { PLACEMENT_CREDENTIAL_LINK, PLACEMENT_STEP_LABEL, PLACEMENT_STEPS, placementCredentialProblem, type PlacementStep } from './vllm-control-display';

type StepState = 'done' | 'current' | 'pending' | 'failed';

const STATE_WORD: Record<StepState, string> = { done: 'done', current: 'in progress', pending: 'pending', failed: 'failed' };

/**
 * Where a FAILED request stopped: the first step whose evidence is missing (no commit → it failed
 * committing; no merge commit → merging; otherwise syncing).
 */
function failedStep(request: VllmPlacementRequest): PlacementStep {
  if (!request.commitSha) return 'committed';
  if (!request.mergeCommitSha) return 'merged';
  return 'synced';
}

/** Each step's state. `current` is the step being waited for (the one after the reported status). */
function stepStates(request: VllmPlacementRequest): Record<PlacementStep, StepState> {
  const states = {} as Record<PlacementStep, StepState>;
  if (request.status === 'failed') {
    const at = PLACEMENT_STEPS.indexOf(failedStep(request));
    PLACEMENT_STEPS.forEach((step, index) => {
      states[step] = index < at ? 'done' : index === at ? 'failed' : 'pending';
    });
    return states;
  }
  const reached = PLACEMENT_STEPS.indexOf(request.status);
  PLACEMENT_STEPS.forEach((step, index) => {
    // `requested` is reported once the change is accepted, but nothing is pushed yet: still in progress.
    if (request.status === 'requested') states[step] = index === 0 ? 'current' : 'pending';
    else if (request.status === 'running') states[step] = 'done';
    else states[step] = index <= reached ? 'done' : index === reached + 1 ? 'current' : 'pending';
  });
  return states;
}

function StepIcon({ state }: { state: StepState }) {
  if (state === 'done') return <IconCheck aria-hidden className="text-success-strong size-4 shrink-0" />;
  if (state === 'failed') return <IconX aria-hidden className="text-destructive size-4 shrink-0" />;
  if (state === 'current') return <Spinner className="size-4 shrink-0" />;
  return <span aria-hidden className="border-muted-foreground/50 size-4 shrink-0 rounded-full border" />;
}

function formatTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
}

/** The lifecycle as an ordered list; the step being waited for is `aria-current="step"`. */
export function VllmPlacementStepper({ request }: { request: VllmPlacementRequest }) {
  const states = stepStates(request);
  return (
    <ol aria-label="Placement request progress" className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-4">
      {PLACEMENT_STEPS.map((step) => {
        const state = states[step];
        return (
          <li
            key={step}
            aria-current={state === 'current' || state === 'failed' ? 'step' : undefined}
            className={cn('flex items-start gap-2 text-sm', state === 'pending' && 'text-muted-foreground', state === 'failed' && 'text-destructive')}
            title={PLACEMENT_STEP_LABEL[step].hint}
          >
            <StepIcon state={state} />
            <span>
              <span className={cn(state !== 'pending' && 'font-medium')}>{PLACEMENT_STEP_LABEL[step].title}</span>
              <span className="text-muted-foreground"> — {STATE_WORD[state]}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** TASK-1165 lane T — the deployment repo cannot take a commit yet: say why and link to where it is fixed. */
export function VllmPlacementCredentialCallout({ credential }: { credential: VllmPlacementCredential }) {
  const problem = placementCredentialProblem(credential);
  if (!problem) return null;
  return (
    <div data-testid="vllm-placement-credential" className="border-warning-strong/50 bg-warning/10 flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
      <IconAlertTriangle aria-hidden className="text-warning-strong mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="break-words">
          {problem} <span className="text-muted-foreground font-mono text-xs">PLACEMENT_CREDENTIAL_MISSING</span>
        </p>
        <Link href={PLACEMENT_CREDENTIAL_LINK.href} className="w-fit font-medium underline underline-offset-2">
          {PLACEMENT_CREDENTIAL_LINK.label}
        </Link>
      </div>
    </div>
  );
}

/** "arca/hope-v2-deployment (dev)", or a generic name while the connection names no repo. */
export function placementRepoName(credential: VllmPlacementCredential): string {
  return credential.project ? `${credential.project}${credential.env ? ` (${credential.env})` : ''}` : 'the deployment repository';
}

export interface VllmPlacementStatusProps {
  view: VllmPlacementView;
  onRefresh: () => void;
  refreshing: boolean;
}

/**
 * TASK-1165 AC-3 — the last placement request: requested → committed → merged → synced → running
 * (or failed, with the reason), its merge request, and a refresh. Placement goes through a Git
 * merge request in the deployment repo and Argo, so it takes minutes; only one runs at a time.
 */
export function VllmPlacementStatus({ view, onRefresh, refreshing }: VllmPlacementStatusProps) {
  const request = view.request;
  return (
    <Card role="region" aria-labelledby="vllm-placement-heading" className="gap-3 p-4">
      <div className="flex flex-wrap items-start gap-2">
        <IconGitMerge aria-hidden className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 id="vllm-placement-heading" className="text-sm font-medium">
            Placement
          </h3>
          <p className="text-muted-foreground text-sm">
            {`Placement changes are commits to ${placementRepoName(view.credential)} through a merge request that merges after the repo's CI and is then synced by Argo. This usually takes several minutes. Only one placement change can run at a time.`}
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? <Spinner /> : <IconRefresh aria-hidden />}
          Refresh<span className="sr-only"> placement status</span>
        </Button>
      </div>

      <VllmPlacementCredentialCallout credential={view.credential} />

      {request ? (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground text-xs">
            {[`Request ${request.requestId}`, request.requestedBy ? `by ${request.requestedBy}` : null, formatTime(request.requestedAt)]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <VllmPlacementStepper request={request} />
          {request.status === 'failed' ? (
            <div data-testid="vllm-placement-failure" className="border-destructive/50 bg-destructive/5 flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
              <IconAlertTriangle aria-hidden className="text-destructive mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">
                <span className="font-medium">Placement failed.</span> {request.failureReason ?? 'No reason was recorded.'}
              </span>
            </div>
          ) : null}
          {request.mergeRequestUrl ? (
            <a href={request.mergeRequestUrl} target="_blank" rel="noreferrer" className="inline-flex w-fit items-center gap-1 text-sm font-medium underline underline-offset-2">
              {`Merge request${request.mergeRequestIid !== null ? ` !${request.mergeRequestIid}` : ''}`}
              <IconExternalLink aria-hidden className="size-3.5" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">No placement change has been requested from the console yet.</p>
      )}
    </Card>
  );
}
