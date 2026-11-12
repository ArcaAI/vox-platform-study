import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../common/base.service';
import { isSuperAdmin } from '../../common/tenant-guards';
import type { IActiveUserContext } from '../../interfaces';
import { IProviderConnectionService } from '../ai-provider-connection/IProviderConnectionService';
import { sanitizeProviderExtras } from '../ai-provider-connection/provider-extras';
import { refuseOverCapacity, VllmFleetReader } from '../model-residency/vllm-fleet.reader';
import {
  placementProblems,
  VLLM_PLACEMENT_DEFAULTS,
  VLLM_PLACEMENT_KEY,
  VLLM_PLACEMENT_SERVICE_POOLS_KEY,
  VLLM_PLACEMENT_STATUS_KEY,
  type VllmPlacementConfig,
  type VllmPlacementRequestRecord,
  type VllmPlacementStatus,
} from '../settings-registry/descriptors/vllm-placement.descriptors';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import { SettingsRegistryWriteService } from '../settings-registry/settings-registry-write.service';
import type {
  VllmPlacementApplyResponse,
  VllmPlacementCredentialResponse,
  VllmPlacementRequestResponse,
  VllmPlacementUpdateRequest,
  VllmPlacementViewResponse,
} from './dto/vllm-placement.dto';
import { GitLabClient, type GitLabClientPort } from './gitlab.client';
import type { IVllmPlacementService } from './IVllmPlacementService';
import { PLACEMENT_REPO_TEMPLATES, placedInstances, planPlacementActions, renderPlacementFiles } from './vllm-placement.render';

/** Where the placement commit goes: the SYSTEM `deployment:gitlab` connection's `baseUrl` and `extraJson.{project, env}`. */
export interface VllmPlacementRepoConfig {
  baseUrl: string;
  project: string;
  env: string;
}

/** The provider connection that holds the deployment-repo token (TASK-1165 lane T). */
export const PLACEMENT_CONNECTION = { service: 'deployment', provider: 'gitlab' } as const;
/** Where a platform admin sets it — named in every refusal so the console can link there. */
export const PLACEMENT_CREDENTIAL_CONSOLE_PATH = 'AI providers → Deployment repository (GitLab)';

/** The connection-plane reads the placement service needs (a fake in tests). */
export type VllmPlacementConnectionPort = Pick<IProviderConnectionService, 'findDefaultRow' | 'resolveCredential'>;

/** Builds the GitLab client for a repo + token (a fake in tests). */
export type VllmPlacementGitLabFactory = (repo: VllmPlacementRepoConfig, token: string) => GitLabClientPort;
export const VLLM_PLACEMENT_GITLAB_FACTORY = Symbol('VLLM_PLACEMENT_GITLAB_FACTORY');
/** Pauses between auto-merge attempts right after the MR opens (GitLab needs its pipeline to exist first). */
export const VLLM_PLACEMENT_AUTO_MERGE_DELAYS_MS = Symbol('VLLM_PLACEMENT_AUTO_MERGE_DELAYS_MS');

/** The overlay name becomes a repo path segment; the connection's write path enforces the same shape. */
const OVERLAY_ENV = /^[a-z0-9-]+$/;
/** A request whose MR is still open blocks the next one (two MRs would race on the same files). */
const IN_FLIGHT: ReadonlySet<VllmPlacementStatus> = new Set(['requested', 'committed']);
const FAILED_PIPELINES = new Set(['failed', 'canceled']);

const defaultGitLabFactory: VllmPlacementGitLabFactory = (repo, token) => new GitLabClient({ baseUrl: repo.baseUrl, project: repo.project, token });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Order-independent form of a placement, to tell whether a write changes anything. */
function canonical(placement: VllmPlacementConfig): string {
  return JSON.stringify(
    placedInstances(placement).concat(
      Object.keys(placement)
        .sort()
        .map((pool) => ({ pool, gpu: -1, replicas: -1 })),
    ),
  );
}

/**
 * TASK-1165 AC-3 (C-4, OD-1, OD-2) — console-driven vLLM placement.
 *
 * `apply` validates the placement (C-4 rules, pools declared in `vllm.pools`, a Service in the repo
 * base for every placed pool — `vllm.placement.repo.servicePools`), checks the new placement's cards
 * (AC-2), then writes the `vllm.placement` setting and renders it into the deployment repo as ONE
 * commit on `vllm-placement/<requestId>` (created from `main` in the same call) plus an MR to `main`
 * set to merge when its pipeline succeeds. Nothing here talks to the cluster: Argo syncs `main`.
 *
 * The last request is a small persisted record — the `vllm.placement.status` setting — advanced on
 * every read: `committed` → `merged` / `failed` from the MR (GitLab), then `synced` / `running` from
 * the instance heartbeats, because the gateway has no Argo client. `synced` = the pods of the placed
 * pools changed since the request (a new pod appeared or an old one left); `running` = every instance
 * reports exactly its replicas (`hope-vllm-<pool>-gpu<n>-…` pods) and no other pod of those pools is left.
 *
 * The GitLab token and the repo coordinates are the SYSTEM `AiProviderConnection(deployment, gitlab)`
 * (TASK-1165 lane T): the token through `resolveCredential` (Vault-Transit ciphertext at rest, never
 * logged, never returned), the coordinates from the row's `baseUrl` and `extraJson.{project, env}`.
 * A missing, disabled, keyless or incomplete connection → 503 `PLACEMENT_CREDENTIAL_MISSING`, which
 * names the console card a platform admin fixes it on.
 */
@Injectable()
export class VllmPlacementService extends BaseService implements IVllmPlacementService {
  private readonly logger = new Logger(VllmPlacementService.name);
  private readonly gitlabFactory: VllmPlacementGitLabFactory;
  private readonly autoMergeDelaysMs: number[];

  constructor(
    private readonly fleet: VllmFleetReader,
    private readonly effectiveSettings: EffectiveSettingsService,
    private readonly settingsWrite: SettingsRegistryWriteService,
    eventEmitter: EventEmitter2,
    clsService: ClsService<IActiveUserContext>,
    @Inject(IProviderConnectionService) private readonly connections: VllmPlacementConnectionPort,
    @Optional() @Inject(VLLM_PLACEMENT_GITLAB_FACTORY) gitlabFactory?: VllmPlacementGitLabFactory,
    @Optional() @Inject(VLLM_PLACEMENT_AUTO_MERGE_DELAYS_MS) autoMergeDelaysMs?: number[],
  ) {
    super(eventEmitter, clsService, ResourceType.ModelResidencyPolicy);
    this.gitlabFactory = gitlabFactory ?? defaultGitLabFactory;
    this.autoMergeDelaysMs = autoMergeDelaysMs ?? [1000, 2000];
  }

  async getView(): Promise<VllmPlacementViewResponse> {
    this.assertPlatformAdmin('read the vLLM placement');
    const [placement, servicePools, connection, record] = await Promise.all([
      this.fleet.readPlacement(),
      this.readServicePools(),
      this.readConnection(),
      this.readRecord(),
    ]);
    const request = record ? await this.refresh(record, connection.usable) : null;
    return {
      placement,
      servicePools,
      credential: connection.state,
      request: request ? toResponse(request) : null,
      statusSource: 'heartbeats',
    };
  }

  async apply(request: VllmPlacementUpdateRequest): Promise<VllmPlacementApplyResponse> {
    this.assertPlatformAdmin('apply a vLLM placement');
    const placement = request.placement;
    const force = request.force === true;
    const reason = request.reason?.trim() || null;

    const problems = placementProblems(placement);
    if (problems.length > 0) {
      throw new BadRequestException({ code: 'PLACEMENT_INVALID', message: `The placement is invalid — ${problems.join(' | ')}.`, problems });
    }
    // TASK-1178 F-1 — the status version is read BEFORE the record the in-flight guard checks, and the
    // `requested` write CASes on it: of two concurrent applies, the second fails the CAS (412) instead of
    // passing the guard on a stale record and opening a second merge request.
    const statusVersion = await this.settingsWrite.getBackingRowVersion(VLLM_PLACEMENT_STATUS_KEY, 'system');
    const [pools, servicePools, current] = await Promise.all([this.fleet.readPools(), this.readServicePools(), this.readRecord()]);
    const unknown = Object.keys(placement)
      .filter((pool) => !pools[pool])
      .sort();
    if (unknown.length > 0) {
      throw new BadRequestException({ code: 'POOL_UNKNOWN', message: `vllm.pools declares no pool ${unknown.join(', ')}.`, pools: unknown });
    }
    const noService = Object.keys(placement)
      .filter((pool) => placement[pool].instances.length > 0 && !servicePools.includes(pool))
      .sort();
    if (noService.length > 0) {
      throw new ConflictException({
        code: 'POOL_SERVICE_MISSING',
        message: `The deployment repo base declares no Service for ${noService.map((p) => `hope-vllm-${p}`).join(', ')}; add it there, then to ${VLLM_PLACEMENT_SERVICE_POOLS_KEY}.`,
        pools: noService,
        servicePools,
      });
    }

    // AC-2 — every card the new placement uses, under the current pool budgets.
    let capacity: VllmPlacementApplyResponse['capacity'] = 'not_required';
    let checkedGpus: number[] = [];
    let unavailableGpus: number[] = [];
    if (placedInstances(placement).some((i) => i.replicas > 0)) {
      const { assessment } = await this.fleet.assess(pools, placement);
      refuseOverCapacity(assessment, force);
      checkedGpus = assessment.checkedGpus;
      unavailableGpus = assessment.unavailable.map((u) => u.gpu);
      capacity = unavailableGpus.length > 0 ? 'forced' : 'checked';
    }

    if (current && IN_FLIGHT.has(current.status)) {
      throw new ConflictException({
        code: 'PLACEMENT_IN_PROGRESS',
        message: `Placement request ${current.requestId} is still ${current.status}; wait for its merge request to merge or fail.`,
        requestId: current.requestId,
        status: current.status,
        mergeRequestUrl: current.mergeRequestUrl ?? null,
      });
    }
    const connection = await this.readConnection();
    if (!connection.usable) {
      throw new ServiceUnavailableException({
        code: 'PLACEMENT_CREDENTIAL_MISSING',
        message: `The deployment repository connection ${connection.problem}, so placement cannot be committed. A platform admin sets it under ${PLACEMENT_CREDENTIAL_CONSOLE_PATH}.`,
        consolePath: PLACEMENT_CREDENTIAL_CONSOLE_PATH,
      });
    }
    const { repo, token } = connection.usable;
    const git = this.gitlabFactory(repo, token);

    let plan: ReturnType<typeof planPlacementActions>;
    try {
      plan = planPlacementActions(renderPlacementFiles(placement, repo.env), await this.readRepoFiles(git, repo.env), repo.env);
    } catch (error) {
      throw new BadGatewayException({ code: 'PLACEMENT_GIT_FAILED', message: `Could not read the deployment repo: ${messageOf(error)}` });
    }

    await this.writePlacementIfChanged(placement);
    const fileActions = plan.actions.map((a) => ({ action: a.action, filePath: a.file_path }));
    if (plan.actions.length === 0) {
      this.audit('vllm.placement.apply', { outcome: 'unchanged', placement, force, unavailableGpus, reason, env: repo.env });
      return {
        outcome: 'unchanged',
        request: current ? toResponse(current) : null,
        capacity,
        checkedGpus,
        unavailableGpus,
        actions: [],
        keptFiles: plan.kept,
      };
    }

    const requestId = randomUUID();
    const branch = `vllm-placement/${requestId}`;
    const now = () => new Date().toISOString();
    let record: VllmPlacementRequestRecord = {
      requestId,
      status: 'requested',
      requestedAt: now(),
      requestedBy: this.requestUserId,
      updatedAt: now(),
      reason,
      env: repo.env,
      branch,
      commitSha: null,
      mergeRequestIid: null,
      mergeRequestUrl: null,
      autoMergeSet: false,
      mergeCommitSha: null,
      placement,
      podsAtRequest: (await this.observe(placement)).pods,
      failureReason: null,
    };
    await this.writeRecord(record, statusVersion);

    const summary = summarise(placement);
    try {
      const { sha } = await git.commit({
        branch,
        startBranch: PLACEMENT_REPO_TEMPLATES.targetBranch,
        message: `vllm placement (${repo.env}): ${summary}\n\nRequested from the HOPE console (request ${requestId}).${reason ? `\nReason: ${reason}` : ''}`,
        actions: plan.actions,
      });
      record = { ...record, status: 'committed', commitSha: sha, updatedAt: now() };
      const mr = await git.createMergeRequest({
        sourceBranch: branch,
        targetBranch: PLACEMENT_REPO_TEMPLATES.targetBranch,
        title: `vLLM placement (${repo.env}): ${summary}`,
        description: [
          `Generated by the HOPE vLLM placement service (TASK-1165), request \`${requestId}\`, by user \`${this.requestUserId ?? 'unknown'}\`.`,
          reason ? `Reason: ${reason}` : null,
          '',
          ...fileActions.map((a) => `- ${a.action} \`${a.filePath}\``),
          '',
          'Merges automatically when the pipeline succeeds; Argo syncs `main`.',
        ]
          .filter((line) => line !== null)
          .join('\n'),
      });
      record = {
        ...record,
        mergeRequestIid: mr.iid,
        mergeRequestUrl: mr.webUrl,
        autoMergeSet: await this.trySetAutoMerge(git, mr.iid, this.autoMergeDelaysMs),
      };
    } catch (error) {
      record = { ...record, status: 'failed', failureReason: `GitLab refused the change: ${messageOf(error)}`, updatedAt: now() };
      await this.writeRecord(record);
      this.audit('vllm.placement.apply', {
        outcome: 'failed',
        requestId,
        placement,
        force,
        unavailableGpus,
        reason,
        env: repo.env,
        failureReason: record.failureReason,
      });
      throw new BadGatewayException({ code: 'PLACEMENT_GIT_FAILED', message: record.failureReason, requestId });
    }
    await this.writeRecord(record);
    this.audit('vllm.placement.apply', {
      outcome: 'requested',
      requestId,
      placement,
      force,
      unavailableGpus,
      reason,
      env: repo.env,
      branch,
      commitSha: record.commitSha,
      mergeRequestIid: record.mergeRequestIid,
      autoMergeSet: record.autoMergeSet,
    });
    return { outcome: 'requested', request: toResponse(record), capacity, checkedGpus, unavailableGpus, actions: fileActions, keptFiles: plan.kept };
  }

  // ── status lifecycle ──────────────────────────────────────────────────────

  /** Advance the record from GitLab (committed → merged | failed) and the heartbeats (merged → synced → running). Never throws. */
  private async refresh(record: VllmPlacementRequestRecord, usable: UsableConnection | null): Promise<VllmPlacementRequestRecord> {
    let next: VllmPlacementRequestRecord = { ...record };
    try {
      if (next.status === 'failed' && usable && typeof next.mergeRequestIid === 'number') {
        // A CI failure is often fixed outside the console (a fix merged into the MR branch, a
        // pipeline retry), so a failed request with an MR keeps following it. Merged → `merged`;
        // open with a pipeline that is no longer failed → back to `committed`, re-arming the
        // auto-merge GitLab cancelled on the failure. A closed MR or a still-failed pipeline stays
        // `failed`. A failure with no MR (GitLab refused the commit) is never re-checked.
        const git = this.gitlabFactory(usable.repo, usable.token);
        const mr = await git.getMergeRequest(next.mergeRequestIid);
        const { failureReason: _stale, ...cleared } = next;
        if (mr.state === 'merged') next = { ...cleared, status: 'merged', mergeCommitSha: mr.mergeCommitSha };
        else if (mr.state === 'opened' && mr.pipelineStatus && !FAILED_PIPELINES.has(mr.pipelineStatus)) {
          next = { ...cleared, status: 'committed', autoMergeSet: await this.trySetAutoMerge(git, next.mergeRequestIid, []) };
        }
      } else if (next.status === 'committed' && usable && typeof next.mergeRequestIid === 'number') {
        const git = this.gitlabFactory(usable.repo, usable.token);
        const mr = await git.getMergeRequest(next.mergeRequestIid);
        if (mr.state === 'merged') next = { ...next, status: 'merged', mergeCommitSha: mr.mergeCommitSha };
        else if (mr.state === 'closed') next = { ...next, status: 'failed', failureReason: 'The merge request was closed without merging.' };
        else if (mr.pipelineStatus && FAILED_PIPELINES.has(mr.pipelineStatus)) {
          next = {
            ...next,
            status: 'failed',
            failureReason: `The deployment repo CI did not pass (pipeline ${mr.pipelineStatus}); the merge request was not merged.`,
          };
        } else if (!next.autoMergeSet) next = { ...next, autoMergeSet: await this.trySetAutoMerge(git, next.mergeRequestIid, []) };
      }
      if ((next.status === 'merged' || next.status === 'synced') && next.placement) {
        const observed = await this.observe(next.placement);
        if (observed.heartbeat === 'live') {
          const before = new Set(next.podsAtRequest ?? []);
          const changed = observed.pods.length !== before.size || observed.pods.some((pod) => !before.has(pod));
          if (observed.running) next = { ...next, status: 'running' };
          else if (next.status === 'merged' && changed) next = { ...next, status: 'synced' };
        }
      }
    } catch (error) {
      this.logger.warn({ message: 'vllm.placement.refresh_failed', requestId: record.requestId, error: messageOf(error) });
      return record;
    }
    const moved = next.status !== record.status;
    if (!moved && next.autoMergeSet === record.autoMergeSet) return record;
    next = { ...next, updatedAt: new Date().toISOString() };
    try {
      await this.writeRecord(next);
    } catch (error) {
      // A concurrent reader advanced it first (412); the next read sees theirs.
      this.logger.warn({ message: 'vllm.placement.status_write_failed', requestId: record.requestId, error: messageOf(error) });
    }
    if (moved)
      this.audit('vllm.placement.status', {
        requestId: next.requestId,
        from: record.status,
        to: next.status,
        failureReason: next.failureReason ?? null,
      });
    return next;
  }

  /** The pods of the placed pools, and whether every instance runs exactly its replicas with no stray pod. */
  private async observe(placement: VllmPlacementConfig): Promise<{ heartbeat: 'live' | 'unavailable'; pods: string[]; running: boolean }> {
    const pools = Object.keys(placement).sort();
    const perPool = await Promise.all(pools.map((pool) => this.fleet.readReplicas(pool)));
    if (perPool.some((p) => p.heartbeat !== 'live')) return { heartbeat: 'unavailable', pods: [], running: false };
    let running = true;
    const pods: string[] = [];
    pools.forEach((pool, i) => {
      const names = perPool[i].replicas.map((r) => r.pod);
      pods.push(...names);
      const instances = placement[pool].instances.filter((inst) => inst.replicas > 0);
      const prefixOf = (gpu: number) => `hope-vllm-${pool}-gpu${gpu}-`;
      for (const inst of instances) if (names.filter((n) => n.startsWith(prefixOf(inst.gpu))).length !== inst.replicas) running = false;
      if (names.some((n) => !instances.some((inst) => n.startsWith(prefixOf(inst.gpu))))) running = false;
    });
    return { heartbeat: 'live', pods: pods.sort(), running };
  }

  /** `false` (never a throw) when GitLab will not take auto-merge yet; the next read retries. */
  private async trySetAutoMerge(git: GitLabClientPort, iid: number, delaysMs: number[]): Promise<boolean> {
    for (const delay of [0, ...delaysMs]) {
      if (delay > 0) await sleep(delay);
      try {
        if (await git.setAutoMerge(iid)) return true;
      } catch (error) {
        this.logger.warn({ message: 'vllm.placement.auto_merge_failed', iid, error: messageOf(error) });
        return false;
      }
    }
    return false;
  }

  // ── reads / writes ────────────────────────────────────────────────────────

  /** The index and instance kustomizations under `overlays/<env>/vllm` on the target branch. */
  private async readRepoFiles(git: GitLabClientPort, env: string): Promise<Map<string, string>> {
    const dir = PLACEMENT_REPO_TEMPLATES.instancesDir.split('{env}').join(env);
    const ref = PLACEMENT_REPO_TEMPLATES.targetBranch;
    const paths = (await git.listTree(dir, ref)).filter((e) => e.type === 'blob' && e.path.endsWith('/kustomization.yaml')).map((e) => e.path);
    const contents = await Promise.all(paths.map((path) => git.getFile(path, ref)));
    return new Map(paths.flatMap((path, i) => (contents[i] === null ? [] : [[path, contents[i] as string] as [string, string]])));
  }

  /**
   * The SYSTEM `deployment:gitlab` connection: what the console may show about it (never the token),
   * and — only when it is enabled, keyed, complete and its credential resolves — the repo and token.
   */
  private async readConnection(): Promise<PlacementConnection> {
    const { service, provider } = PLACEMENT_CONNECTION;
    const row = await this.connections.findDefaultRow(service, provider, SYSTEM_TENANT_ID);
    if (!row) {
      return { state: { configured: false, enabled: false, baseUrl: null, project: null, env: null }, usable: null, problem: 'is not set up' };
    }
    const extras = sanitizeProviderExtras(row.extraJson);
    const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const baseUrl = text(row.baseUrl);
    const project = text(extras.project);
    const env = text(extras.env);
    const configured = (row.encryptedApiKey?.length ?? 0) > 0;
    const state: VllmPlacementCredentialResponse = { configured, enabled: row.enabled, baseUrl, project, env };
    if (!row.enabled) return { state, usable: null, problem: 'is disabled' };
    if (!configured) return { state, usable: null, problem: 'has no access token' };
    if (!baseUrl || !project || !env || !OVERLAY_ENV.test(env))
      return { state, usable: null, problem: 'is missing its base URL, project or environment' };
    const resolved = await this.connections.resolveCredential(service, provider, SYSTEM_TENANT_ID);
    if (resolved.outcome !== 'resolved' || !resolved.apiKey) {
      return { state, usable: null, problem: `token could not be read (${resolved.outcome})` };
    }
    return { state, usable: { repo: { baseUrl, project, env }, token: resolved.apiKey }, problem: null };
  }

  private async readServicePools(): Promise<string[]> {
    const { value } = await this.effectiveSettings.resolveEffective(VLLM_PLACEMENT_SERVICE_POOLS_KEY, { tenantId: SYSTEM_TENANT_ID });
    return Array.isArray(value)
      ? value.filter((v): v is string => typeof v === 'string')
      : [...VLLM_PLACEMENT_DEFAULTS[VLLM_PLACEMENT_SERVICE_POOLS_KEY]];
  }

  private async readRecord(): Promise<VllmPlacementRequestRecord | null> {
    const { value } = await this.effectiveSettings.resolveEffective(VLLM_PLACEMENT_STATUS_KEY, { tenantId: SYSTEM_TENANT_ID });
    const record = value as Partial<VllmPlacementRequestRecord> | null;
    return record && typeof record.requestId === 'string' ? (structuredClone(record) as VllmPlacementRequestRecord) : null;
  }

  private async writeRecord(record: VllmPlacementRequestRecord, expectedVersion?: number): Promise<void> {
    await this.writeSetting(VLLM_PLACEMENT_STATUS_KEY, record, expectedVersion);
  }

  private async writePlacementIfChanged(placement: VllmPlacementConfig): Promise<void> {
    const current = await this.fleet.readPlacement();
    if (canonical(current) !== canonical(placement)) await this.writeSetting(VLLM_PLACEMENT_KEY, placement);
  }

  /**
   * One write through the settings lane, compared-and-set on `expectedVersion` when the caller read it before the
   * value it decided on (TASK-1178 F-1), else on the row version read just before the write.
   */
  private async writeSetting(key: string, value: unknown, expectedVersion?: number): Promise<void> {
    const version = expectedVersion ?? (await this.settingsWrite.getBackingRowVersion(key, 'system'));
    await this.settingsWrite.write(key, value, { scope: 'system', expectedVersion: version > 0 ? version : undefined, managedBy: 'vllm-placement' });
  }

  private audit(action: string, data: Record<string, unknown>): void {
    this.broadcastSysEvent(SysEventType.ResourceUpdated, { data: { action, service: 'vllm', ...data } });
  }

  /** The vLLM residency platform-admin rule (SUPER_ADMIN, tenant-less). Row-independent; runs FIRST. */
  private assertPlatformAdmin(action: string): void {
    if (!isSuperAdmin(this.requestUser)) throw new ForbiddenException(`Only platform administrators may ${action}.`);
    if (this.tenantId) throw new ForbiddenException(`vLLM placement is platform-wide; clear the working tenant to ${action}.`);
  }
}

interface UsableConnection {
  repo: VllmPlacementRepoConfig;
  token: string;
}

interface PlacementConnection {
  state: VllmPlacementCredentialResponse;
  usable: UsableConnection | null;
  /** Why it is not usable, completing "The deployment repository connection …". */
  problem: string | null;
}

function summarise(placement: VllmPlacementConfig): string {
  const parts = placedInstances(placement).map((i) => `${i.pool}@gpu${i.gpu}×${i.replicas}`);
  return parts.length > 0 ? parts.join(', ') : 'no instances';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toResponse(r: VllmPlacementRequestRecord): VllmPlacementRequestResponse {
  return {
    requestId: r.requestId,
    status: r.status,
    requestedAt: r.requestedAt,
    requestedBy: r.requestedBy ?? null,
    updatedAt: r.updatedAt ?? null,
    reason: r.reason ?? null,
    env: r.env ?? null,
    branch: r.branch ?? null,
    commitSha: r.commitSha ?? null,
    mergeRequestIid: r.mergeRequestIid ?? null,
    mergeRequestUrl: r.mergeRequestUrl ?? null,
    autoMergeSet: r.autoMergeSet === true,
    mergeCommitSha: r.mergeCommitSha ?? null,
    placement: r.placement ?? null,
    failureReason: r.failureReason ?? null,
  };
}
