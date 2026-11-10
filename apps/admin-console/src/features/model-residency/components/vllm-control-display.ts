/**
 * TASK-1165 lane C — pure helpers for the vLLM control surfaces (pool form, placement, Serving tab):
 * the named refusals of the pool / placement / serving writes, read from the parsed error body
 * (`GatewayError.details`) and its status — never from the message string — plus the shape and GiB
 * wording the panel and the Serving tab share.
 */

import type { VllmEngineShape, VllmGpuCapacityOverrun, VllmPlacementCredential, VllmPlacementStatusValue } from '../api/types';
import { formatGiB } from './vllm-residency-display';

export type VllmControlRefusalCode =
  | 'GPU_CAPACITY_EXCEEDED'
  | 'GPU_INVENTORY_UNAVAILABLE'
  | 'VRAM_BUDGET_EXCEEDED'
  | 'POOL_IN_USE'
  | 'POOL_SERVICE_MISSING'
  | 'POOL_UNKNOWN'
  | 'POOL_NAME_INVALID'
  | 'PLACEMENT_IN_PROGRESS'
  | 'PLACEMENT_GIT_FAILED'
  | 'PLACEMENT_CREDENTIAL_MISSING'
  | 'PLACEMENT_INVALID'
  /** 412 — another admin wrote the setting between the gateway's read and its write. */
  | 'VERSION_CONFLICT';

const CODES: ReadonlySet<string> = new Set<VllmControlRefusalCode>([
  'GPU_CAPACITY_EXCEEDED',
  'GPU_INVENTORY_UNAVAILABLE',
  'VRAM_BUDGET_EXCEEDED',
  'POOL_IN_USE',
  'POOL_SERVICE_MISSING',
  'POOL_UNKNOWN',
  'POOL_NAME_INVALID',
  'PLACEMENT_IN_PROGRESS',
  'PLACEMENT_GIT_FAILED',
  'PLACEMENT_CREDENTIAL_MISSING',
  'PLACEMENT_INVALID',
]);

/**
 * TASK-1165 lane T — the placement token is the SYSTEM `deployment/gitlab` provider connection, which
 * a platform admin manages on Platform credentials (TASK-1168). Every "credential" message links there.
 */
export const PLACEMENT_CREDENTIAL_CARD = 'Platform credentials → Deployment repository (GitLab)';
export const PLACEMENT_CREDENTIAL_HREF = '/platform-credentials#deployment-repository';
export const PLACEMENT_CREDENTIAL_LINK = { href: PLACEMENT_CREDENTIAL_HREF, label: 'Set up the deployment repository' } as const;
const CREDENTIAL_FIX = `A platform admin sets the GitLab token under ${PLACEMENT_CREDENTIAL_CARD}.`;

/** Why placement cannot commit with this connection, or `null` when it can. Mirrors the gateway's 503 reasons. */
export function placementCredentialProblem(credential: VllmPlacementCredential): string | null {
  if (!credential.baseUrl && !credential.project && !credential.configured && !credential.enabled) {
    return `The deployment repository connection is not set up. ${CREDENTIAL_FIX}`;
  }
  if (!credential.enabled) return `The deployment repository connection is disabled. ${CREDENTIAL_FIX}`;
  if (!credential.configured) return `No GitLab access token is stored for the deployment repository. ${CREDENTIAL_FIX}`;
  if (!credential.baseUrl || !credential.project || !credential.env) {
    return `The deployment repository connection is missing its server, project or environment. ${CREDENTIAL_FIX}`;
  }
  return null;
}

export interface VllmControlRefusal {
  code: VllmControlRefusalCode;
  /** Short name, sentence case, no full stop. */
  title: string;
  /** One sentence per line: what happened, with the numbers. */
  lines: string[];
  /** GPU_INVENTORY_UNAVAILABLE — the write may be retried with `force` (audited). */
  forceable?: boolean;
  /** PLACEMENT_IN_PROGRESS — the MR of the request still running. */
  mergeRequestUrl?: string | null;
  /** PLACEMENT_CREDENTIAL_MISSING — where in the console it is fixed. */
  link?: { href: string; label: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** "GPU 0 (NVIDIA X): needs 18 GiB — pools 14 + other workloads 3 (24 h peak) + headroom 1 — of 16 GiB; over by 2 GiB." */
export function capacityOverrunLine(card: VllmGpuCapacityOverrun): string {
  return (
    `GPU ${card.gpu} (${card.name}): needs ${formatGiB(card.requiredGiB)} GiB — pools ${formatGiB(card.poolsGiB)} + other workloads ` +
    `${formatGiB(card.otherWorkloadsPeakGiB)} (24 h peak) + headroom ${formatGiB(card.headroomGiB)} — of ${formatGiB(card.totalGiB)} GiB; ` +
    `over by ${formatGiB(card.overByGiB)} GiB.`
  );
}

function isOverrun(value: unknown): value is VllmGpuCapacityOverrun {
  return isRecord(value) && typeof value['gpu'] === 'number' && typeof value['requiredGiB'] === 'number' && typeof value['totalGiB'] === 'number';
}

/**
 * The named refusal a pool / placement / serving write carries, or null for any other failure.
 * `subject` names the model for VRAM_BUDGET_EXCEEDED when the body does not.
 */
export function asVllmControlRefusal(error: unknown, subject?: string): VllmControlRefusal | null {
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 412) {
    return {
      code: 'VERSION_CONFLICT',
      title: 'Changed by another admin',
      lines: ['Another admin changed the vLLM pools at the same time. The view was refreshed — try again.'],
    };
  }
  const details = (error as { details?: unknown } | null)?.details;
  if (!isRecord(details) || typeof details['code'] !== 'string' || !CODES.has(details['code'])) return null;
  const code = details['code'] as Exclude<VllmControlRefusalCode, 'VERSION_CONFLICT'>;
  const message = str(details['message']);
  const pool = str(details['pool']);
  switch (code) {
    case 'GPU_CAPACITY_EXCEEDED': {
      const cards = Array.isArray(details['cards']) ? details['cards'].filter(isOverrun) : [];
      return { code, title: "Doesn't fit on the GPU", lines: cards.length > 0 ? cards.map(capacityOverrunLine) : [message ?? 'A GPU would be over capacity.'] };
    }
    case 'GPU_INVENTORY_UNAVAILABLE': {
      const gpus = Array.isArray(details['gpus']) ? details['gpus'].filter(isRecord) : [];
      const named = gpus
        .filter((gpu) => typeof gpu['gpu'] === 'number')
        .map((gpu) => `GPU ${String(gpu['gpu'])} (${gpu['reason'] === 'heartbeat' ? 'replica heartbeats unreadable' : 'no DCGM reading'})`);
      return {
        code,
        title: "Can't measure the GPU",
        lines: [
          named.length > 0 ? `Cannot measure ${named.join(', ')}.` : (message ?? 'A GPU could not be measured.'),
          'You can apply without a capacity check; that is audited, and it never waives GPU_CAPACITY_EXCEEDED.',
        ],
        forceable: true,
      };
    }
    case 'VRAM_BUDGET_EXCEEDED': {
      const need = num(details['vramGiB']);
      const budget = num(details['vramBudgetGiB']);
      const model = str(details['modelRef']) ?? subject ?? 'The model';
      return {
        code,
        title: 'Too large for the pool',
        lines: [
          need !== undefined && budget !== undefined
            ? `${model} needs ${formatGiB(need)} GiB; ${pool ? `pool ${pool}` : 'the pool'} would have a budget of ${formatGiB(budget)} GiB.`
            : (message ?? "It needs more VRAM than the pool's budget."),
        ],
      };
    }
    case 'POOL_IN_USE': {
      const pins = strings(details['pins']);
      const placed = details['placed'] === true;
      const uses = [placed ? 'is placed on a GPU' : null, pins.length > 0 ? `pins ${pins.join(', ')}` : null].filter(Boolean).join(' and ');
      return { code, title: 'Pool in use', lines: [`${pool ? `Pool ${pool}` : 'The pool'} ${uses || 'is in use'}. Remove its placement and pins first.`] };
    }
    case 'POOL_SERVICE_MISSING': {
      const pools = strings(details['pools']);
      const services = pools.length > 0 ? pools.map((p) => `hope-vllm-${p}`).join(', ') : 'for this pool';
      return {
        code,
        title: 'No Service in the deployment repo',
        lines: [`The deployment repo has no Service ${services}. Add it to the repo base, then to vllm.placement.repo.servicePools.`],
      };
    }
    case 'POOL_UNKNOWN':
      return { code, title: 'Unknown pool', lines: [message ?? 'vllm.pools does not declare that pool.'] };
    case 'POOL_NAME_INVALID':
      return { code, title: 'Invalid pool name', lines: ['A pool name is lowercase letters, digits and hyphens.'] };
    case 'PLACEMENT_IN_PROGRESS': {
      const running = str(details['status']);
      return {
        code,
        title: 'A placement change is running',
        lines: [
          `Another placement change is still ${running ?? 'in progress'}. Only one placement change can run at a time; wait for it to finish or fail.`,
        ],
        mergeRequestUrl: str(details['mergeRequestUrl']) ?? null,
      };
    }
    case 'PLACEMENT_GIT_FAILED':
      return { code, title: 'GitLab failed', lines: [message ?? 'The deployment repo could not be read or written.'] };
    case 'PLACEMENT_CREDENTIAL_MISSING':
      return {
        code,
        title: 'Deployment repository not ready',
        lines: ['The deployment repository connection is missing, disabled or has no GitLab token.', CREDENTIAL_FIX],
        link: { ...PLACEMENT_CREDENTIAL_LINK },
      };
    case 'PLACEMENT_INVALID':
      return { code, title: 'Invalid placement', lines: [message ?? 'The placement is invalid.'] };
  }
}

// ── shapes ──────────────────────────────────────────────────────────────────

/** "6 GiB · 64 sequences · CUDA graphs" — fields left to the engine default are omitted. */
export function formatShape(shape: VllmEngineShape): string {
  const parts = [`${formatGiB(shape.vramGiB)} GiB`];
  if (shape.maxNumSeqs !== null) parts.push(`${shape.maxNumSeqs} sequences`);
  if (shape.enforceEager !== null) parts.push(shape.enforceEager ? 'eager' : 'CUDA graphs');
  return parts.join(' · ');
}

/** MiB → GiB, formatted like every other GiB figure on the panel. */
export function mibToGiB(mib: number): string {
  return formatGiB(mib / 1024);
}

// ── placement lifecycle ────────────────────────────────────────────────────

export const PLACEMENT_STEPS = ['requested', 'committed', 'merged', 'synced', 'running'] as const satisfies readonly VllmPlacementStatusValue[];
export type PlacementStep = (typeof PLACEMENT_STEPS)[number];

export const PLACEMENT_STEP_LABEL: Record<PlacementStep, { title: string; hint: string }> = {
  requested: { title: 'Requested', hint: 'The change was accepted.' },
  committed: { title: 'Committed', hint: 'A branch with the change is pushed and its merge request opened.' },
  merged: { title: 'Merged', hint: "The merge request merged after the deployment repo's CI passed." },
  synced: { title: 'Synced', hint: 'Argo applied the merge to the cluster.' },
  running: { title: 'Running', hint: 'Every placed instance reports a heartbeat.' },
};
