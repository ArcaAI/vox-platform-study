// TASK-1165 — the GATEWAY-ONLY vLLM capacity and placement knobs (AC-2, AC-3; OD-1, OD-2, OD-4).
//
// Beside `vllm.descriptors.ts` (which `apps/vllm` pulls) but deliberately NOT on any pull route:
// no `consumedBy`. A vllm replica neither checks capacity nor places itself; the gateway does both.
//
//  - `vllm.capacity.headroomGiB` (OD-4) — the GiB kept free on every card when a pool edit is
//    checked against it (`GPU_CAPACITY_EXCEEDED`): sum of the budgets of the pools placed on the
//    card + the card's observed 24 h peak of non-vLLM workloads + this > the card total → refused.
//  - `vllm.placement` (C-4, `tests/contracts/vllm-placement.fixture.json`) — the DESIRED placement:
//    `{<pool>: {instances: [{gpu, replicas}]}}`. Applied by the placement service, which renders it
//    into the deployment repo as one commit + an auto-merged MR (OD-1, OD-2). The cross-key rule
//    "pool names must exist in `vllm.pools`" is enforced by that service, since a descriptor
//    validator sees one value only.
//  - `vllm.placement.repo` — WHERE that commit goes (GitLab base URL, project path, overlay env).
//  - `vllm.placement.repo.servicePools` (C-4 amendment) — the pools whose Service the repo base
//    declares; placing any other pool is refused `POOL_SERVICE_MISSING`.
//  - `vllm.placement.status` — the placement service's persisted request record (requested →
//    committed → merged → synced → running | failed). Written by the service, read by the console.
//
// The credential (`vllm.placement.gitlabToken`, vault-kv, `failMode: closed`) is registered with
// the other platform secrets in `platform-secrets.descriptors.ts` (where `vault-kv-coverage.test.ts`
// requires every SecretsService read to be declared); its key is exported from here.
//
// SCOPE: platform-only (`maxScope: 'system'`, `globalOnly: true`), like `vllm.pools`: a card and a
// deployment repo are shared by every tenant, so there is no tenant opinion to express (AC-6).
//
// FAIL MODE: `open-to-default`. None of these selects a model or holds a secret.

import { SettingDescriptor } from '../registry.types';

const CATEGORY = 'vLLM Runtime';

export const VLLM_CAPACITY_HEADROOM_KEY = 'vllm.capacity.headroomGiB';
export const VLLM_PLACEMENT_KEY = 'vllm.placement';
export const VLLM_PLACEMENT_REPO_KEY = 'vllm.placement.repo';
export const VLLM_PLACEMENT_STATUS_KEY = 'vllm.placement.status';
/** C-4 amendment — the pools whose Service (`hope-vllm-<pool>`) the deployment repo base declares. */
export const VLLM_PLACEMENT_SERVICE_POOLS_KEY = 'vllm.placement.repo.servicePools';
/** vault-kv — registered in `platform-secrets.descriptors.ts`; Vault / env NAME `VLLM_PLACEMENT_GITLAB_TOKEN`. */
export const VLLM_PLACEMENT_TOKEN_KEY = 'vllm.placement.gitlabToken';

/** C-4: one (pool, GPU index) pair = one Deployment pinned with `CUDA_VISIBLE_DEVICES=<gpu>`. */
export interface VllmPlacementInstance {
  gpu: number;
  replicas: number;
}

export interface VllmPoolPlacement {
  instances: VllmPlacementInstance[];
}

export type VllmPlacementConfig = Record<string, VllmPoolPlacement>;

export interface VllmPlacementRepoConfig {
  baseUrl: string;
  project: string;
  env: string;
}

/** C-4 `status.values`. */
export const VLLM_PLACEMENT_STATUSES = ['requested', 'committed', 'merged', 'synced', 'running', 'failed'] as const;
export type VllmPlacementStatus = (typeof VLLM_PLACEMENT_STATUSES)[number];

/** The placement service's persisted record of the LAST request (`{}` = none yet). */
export interface VllmPlacementRequestRecord {
  requestId: string;
  status: VllmPlacementStatus;
  requestedAt: string;
  requestedBy?: string | null;
  updatedAt?: string;
  reason?: string | null;
  env?: string;
  branch?: string;
  commitSha?: string | null;
  mergeRequestIid?: number | null;
  mergeRequestUrl?: string | null;
  autoMergeSet?: boolean;
  mergeCommitSha?: string | null;
  placement?: VllmPlacementConfig;
  /** The heartbeat pods of the placed pools when the request was made (the `synced` baseline). */
  podsAtRequest?: string[];
  failureReason?: string | null;
}

export const VLLM_PLACEMENT_DEFAULTS = {
  [VLLM_CAPACITY_HEADROOM_KEY]: 1,
  // The C-4 example, which is the dev overlay as TASK-1164 left it: the `asr` pool on GPU 0 with one
  // replica (`CUDA_VISIBLE_DEVICES=0`, `replicas: 1`); `default` declared but not placed.
  [VLLM_PLACEMENT_KEY]: { asr: { instances: [{ gpu: 0, replicas: 1 }] }, default: { instances: [] } } satisfies VllmPlacementConfig,
  [VLLM_PLACEMENT_REPO_KEY]: {
    baseUrl: 'https://git.taphuynh.dev',
    project: 'arca/hope-v2-deployment',
    env: 'dev',
  } satisfies VllmPlacementRepoConfig,
  // The Services the deployment repo base declares today (`hope-vllm-asr`, `hope-vllm-default`).
  [VLLM_PLACEMENT_SERVICE_POOLS_KEY]: ['asr', 'default'],
  [VLLM_PLACEMENT_STATUS_KEY]: {},
} as const;

/** C-4 `replicas is an integer 0..4`. */
export const VLLM_PLACEMENT_MAX_REPLICAS = 4;
/** A card is never larger than this many GiB of headroom; a bigger value is a unit mistake. */
const MAX_HEADROOM_GIB = 64;

const POOL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ENV_NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
const PROJECT_PATH = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/;
const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isWhole = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Every problem with a placement map (C-4 rules), so a hand-edited map is fixed in one pass. */
export function placementProblems(value: unknown): string[] {
  if (!isRec(value)) return [`${VLLM_PLACEMENT_KEY} must be a JSON object mapping a pool name to its placement`];
  const problems: string[] = [];
  for (const [pool, entry] of Object.entries(value)) {
    if (!POOL_NAME.test(pool)) problems.push(`pool name "${pool}" must be lowercase letters, digits and hyphens`);
    if (!isRec(entry)) {
      problems.push(`pool "${pool}" must be an object with an instances array`);
      continue;
    }
    for (const key of Object.keys(entry)) if (key !== 'instances') problems.push(`pool "${pool}".${key} is not a placement field (instances)`);
    if (!Array.isArray(entry.instances)) {
      problems.push(`pool "${pool}".instances must be an array of {gpu, replicas}`);
      continue;
    }
    const seen = new Set<number>();
    entry.instances.forEach((instance: unknown, i: number) => {
      if (!isRec(instance)) {
        problems.push(`pool "${pool}".instances[${i}] must be an object {gpu, replicas}`);
        return;
      }
      for (const key of Object.keys(instance)) {
        if (key !== 'gpu' && key !== 'replicas') problems.push(`pool "${pool}".instances[${i}].${key} is not an instance field (gpu, replicas)`);
      }
      if (!isWhole(instance.gpu, 0)) problems.push(`pool "${pool}".instances[${i}].gpu must be a whole GPU index of at least 0`);
      else if (seen.has(instance.gpu)) problems.push(`pool "${pool}" may place GPU ${instance.gpu} only once`);
      else seen.add(instance.gpu);
      if (!isWhole(instance.replicas, 0, VLLM_PLACEMENT_MAX_REPLICAS)) {
        problems.push(`pool "${pool}".instances[${i}].replicas must be a whole number between 0 and ${VLLM_PLACEMENT_MAX_REPLICAS}`);
      }
    });
  }
  return problems;
}

function validatePlacement(value: unknown): string | void {
  const problems = placementProblems(value);
  if (problems.length > 0) return `${VLLM_PLACEMENT_KEY} is invalid — ${problems.join(' | ')}.`;
}

function validateHeadroom(value: unknown): string | void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_HEADROOM_GIB) {
    return `The per-card headroom must be a number of GiB between 0 and ${MAX_HEADROOM_GIB}.`;
  }
}

function validateRepo(value: unknown): string | void {
  if (!isRec(value)) return `${VLLM_PLACEMENT_REPO_KEY} must be an object {baseUrl, project, env}.`;
  const problems: string[] = [];
  let url: URL | null = null;
  try {
    url = typeof value.baseUrl === 'string' ? new URL(value.baseUrl) : null;
  } catch {
    url = null;
  }
  if (!url || url.protocol !== 'https:' || url.search || url.hash) problems.push('baseUrl must be an https:// URL with no query or fragment');
  if (typeof value.project !== 'string' || !PROJECT_PATH.test(value.project))
    problems.push('project must be a GitLab project path such as group/name');
  if (typeof value.env !== 'string' || !ENV_NAME.test(value.env))
    problems.push('env must be an overlay name of lowercase letters, digits and hyphens');
  for (const key of Object.keys(value)) if (!['baseUrl', 'project', 'env'].includes(key)) problems.push(`${key} is not a repo field`);
  if (problems.length > 0) return `${VLLM_PLACEMENT_REPO_KEY} is invalid — ${problems.join(' | ')}.`;
}

function validateServicePools(value: unknown): string | void {
  if (!Array.isArray(value)) return `${VLLM_PLACEMENT_SERVICE_POOLS_KEY} must be an array of pool names.`;
  const bad = value.filter((v) => typeof v !== 'string' || !POOL_NAME.test(v));
  if (bad.length > 0) return `${VLLM_PLACEMENT_SERVICE_POOLS_KEY}: every pool name must be lowercase letters, digits and hyphens.`;
  if (new Set(value).size !== value.length) return `${VLLM_PLACEMENT_SERVICE_POOLS_KEY} must list each pool once.`;
}

function validateStatus(value: unknown): string | void {
  if (!isRec(value)) return `${VLLM_PLACEMENT_STATUS_KEY} must be an object.`;
  if (Object.keys(value).length === 0) return;
  if (typeof value.requestId !== 'string' || value.requestId.length === 0) return `${VLLM_PLACEMENT_STATUS_KEY}.requestId must be a string.`;
  if (!(VLLM_PLACEMENT_STATUSES as readonly unknown[]).includes(value.status)) {
    return `${VLLM_PLACEMENT_STATUS_KEY}.status must be one of ${VLLM_PLACEMENT_STATUSES.join(', ')}.`;
  }
}

const PLATFORM_KNOB = {
  tier: 'global-kv',
  sensitivity: 'internal',
  maxScope: 'system',
  editableBy: 'all',
  globalOnly: true,
  failMode: 'open-to-default',
  category: CATEGORY,
} as const;

export const VLLM_PLACEMENT_SETTINGS: SettingDescriptor[] = [
  {
    ...PLATFORM_KNOB,
    key: VLLM_CAPACITY_HEADROOM_KEY,
    dataType: 'number',
    label: 'vLLM: per-card headroom (GiB)',
    description:
      'GiB kept free on every GPU when a vLLM pool or placement edit is checked against the card: the edit is refused `GPU_CAPACITY_EXCEEDED` when the budgets of the pools placed on a card, plus the card`s observed 24 h peak of non-vLLM workloads (DCGM), plus this headroom, exceed the card`s total memory.',
    default: VLLM_PLACEMENT_DEFAULTS[VLLM_CAPACITY_HEADROOM_KEY],
    validate: validateHeadroom,
  },
  {
    ...PLATFORM_KNOB,
    key: VLLM_PLACEMENT_KEY,
    managedBy: 'vllm-placement', // TASK-1165: written only by its service (async GPU-capacity / placement guards)
    dataType: 'json',
    label: 'vLLM: placement on GPUs',
    description:
      'Where each `vllm.pools` pool runs: `{<pool>: {instances: [{gpu, replicas}]}}`. One instance is one Deployment pinned to the physical GPU index (`CUDA_VISIBLE_DEVICES`), with 0 to 4 replicas; a GPU appears once per pool. Apply it from the vLLM residency screen: the platform commits it to the deployment repo through an auto-merged merge request and Argo syncs it. Editing this value here records the desired placement but commits nothing.',
    default: VLLM_PLACEMENT_DEFAULTS[VLLM_PLACEMENT_KEY],
    validate: validatePlacement,
  },
  {
    ...PLATFORM_KNOB,
    key: VLLM_PLACEMENT_REPO_KEY,
    dataType: 'json',
    label: 'vLLM: placement repository',
    description:
      'The GitLab repository the vLLM placement is committed to: `baseUrl` (https), `project` (path, e.g. `arca/hope-v2-deployment`) and `env` (the overlay, `deployment/k8s/overlays/<env>/vllm`). The access token is the Vault secret `VLLM_PLACEMENT_GITLAB_TOKEN`.',
    default: VLLM_PLACEMENT_DEFAULTS[VLLM_PLACEMENT_REPO_KEY],
    validate: validateRepo,
  },
  {
    ...PLATFORM_KNOB,
    key: VLLM_PLACEMENT_SERVICE_POOLS_KEY,
    dataType: 'string[]',
    label: 'vLLM: pools with a Service in the deployment repo',
    description:
      'The pools whose Service (`hope-vllm-<pool>`) the deployment repo base declares. A placement that puts a pool not listed here on a GPU is refused `POOL_SERVICE_MISSING`: its pods would have no Service. Add a pool here only after its Service is in the repo base.',
    default: VLLM_PLACEMENT_DEFAULTS[VLLM_PLACEMENT_SERVICE_POOLS_KEY],
    validate: validateServicePools,
  },
  {
    ...PLATFORM_KNOB,
    key: VLLM_PLACEMENT_STATUS_KEY,
    managedBy: 'vllm-placement', // TASK-1165: written only by its service (async GPU-capacity / placement guards)
    dataType: 'json',
    label: 'vLLM: last placement request',
    description:
      'Written by the placement service, not by hand: the last placement request and where it stands (requested → committed → merged → synced → running, or failed with a reason), with its branch and merge request.',
    default: VLLM_PLACEMENT_DEFAULTS[VLLM_PLACEMENT_STATUS_KEY],
    validate: validateStatus,
  },
];
