import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException, ConflictException, ForbiddenException, HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { VllmFleetReader } from '../../model-residency/vllm-fleet.reader';
import {
  VLLM_CAPACITY_HEADROOM_KEY,
  VLLM_PLACEMENT_KEY,
  VLLM_PLACEMENT_SERVICE_POOLS_KEY,
  VLLM_PLACEMENT_STATUS_KEY,
} from '../../settings-registry/descriptors/vllm-placement.descriptors';
import { VLLM_POOLS_KEY } from '../../settings-registry/descriptors/vllm.descriptors';
import { GitLabError, type GitLabClientPort } from '../gitlab.client';
import { placementIndexPath, placementInstancePath, renderPlacementFiles } from '../vllm-placement.render';
import { VllmPlacementService } from '../vllm-placement.service';

/**
 * TASK-1165 AC-3 (C-4, OD-1, OD-2) — the console's placement is written to the deployment repo as
 * ONE commit on `vllm-placement/<requestId>` + an MR to `main` set to auto-merge; nothing touches
 * the cluster. The request is tracked requested → committed → merged → synced → running | failed;
 * with no Argo client in the gateway, `synced` / `running` come from the instance heartbeats.
 */

const V2 = (
  JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-residency-heartbeat.v2.fixture.json'), 'utf8')) as {
    value: Record<string, unknown>;
  }
).value;
const UUID0 = 'GPU-be50f6fc-0000-0000-0000-000000000000';
// Card 0: 16 GiB; other workloads peaked at 3.79 GiB (9000 MiB − the 5 GiB replica); headroom 1 GiB.
const POOLS = {
  asr: { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 5, maxResidentEngines: 1 },
  default: { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 6, maxResidentEngines: 1 },
  big: { acceptedKinds: ['llm'], pins: [], vramBudgetGiB: 12, maxResidentEngines: 1 },
};
const CURRENT = { asr: { instances: [{ gpu: 0, replicas: 1 }] }, default: { instances: [] } };
const TWO_REPLICAS = { asr: { instances: [{ gpu: 0, replicas: 2 }] }, default: { instances: [] } };

function fakeGitLab(over: Partial<Record<keyof GitLabClientPort, unknown>> = {}, files: Map<string, string> = renderPlacementFiles(CURRENT, 'dev')) {
  const port = {
    listTree: vi.fn(async () => [...files.keys()].map((path) => ({ path, type: 'blob' }))),
    getFile: vi.fn(async (path: string) => files.get(path) ?? null),
    commit: vi.fn(async () => ({ sha: 'c0ffee' })),
    createMergeRequest: vi.fn(async () => ({ iid: 42, webUrl: 'https://git.taphuynh.dev/arca/hope-v2-deployment/-/merge_requests/42' })),
    setAutoMerge: vi.fn(async () => true),
    getMergeRequest: vi.fn(async () => ({ state: 'opened', mergeCommitSha: null, pipelineStatus: 'running', webUrl: null })),
    ...over,
  };
  return port as typeof port & GitLabClientPort;
}

/** The SYSTEM `AiProviderConnection(deployment, gitlab)` row as the placement service reads it. */
interface ConnectionFixture {
  enabled?: boolean;
  token?: string | null;
  baseUrl?: string;
  extraJson?: Record<string, unknown>;
  /** Override what `resolveCredential` answers (a Vault outage, a veto). */
  outcome?: 'resolved' | 'absent' | 'denied' | 'unavailable';
}

interface Opts {
  roles?: string[];
  tenantId?: string;
  /** `null` = no row at all. */
  connection?: ConnectionFixture | null;
  status?: Record<string, unknown>;
  placement?: Record<string, unknown>;
  dcgm?: boolean;
  heartbeats?: Record<string, unknown>;
  gitlab?: ReturnType<typeof fakeGitLab>;
}

function build(opts: Opts = {}) {
  const settings: Record<string, unknown> = {
    [VLLM_POOLS_KEY]: POOLS,
    [VLLM_PLACEMENT_KEY]: opts.placement ?? CURRENT,
    [VLLM_CAPACITY_HEADROOM_KEY]: 1,
    [VLLM_PLACEMENT_SERVICE_POOLS_KEY]: ['asr', 'default'],
    [VLLM_PLACEMENT_STATUS_KEY]: opts.status ?? {},
  };
  const effective = { resolveEffective: vi.fn(async (key: string) => ({ key, value: structuredClone(settings[key]), sourceScope: 'system' })) };
  const write = {
    write: vi.fn(async (key: string, value: unknown) => {
      settings[key] = value;
      return { key, value, version: 2 };
    }),
    getBackingRowVersion: vi.fn(async () => 1),
  };
  const heartbeats = opts.heartbeats ?? { 'vllm:residency:asr:hope-vllm-asr-gpu0-old': { ...V2, reloading: [] } };
  const redis = {
    isConnected: () => true,
    scan: vi.fn(async (pattern: string) => Object.keys(heartbeats).filter((k) => k.startsWith(pattern.replace(/\*$/, '')))),
    get: vi.fn(async (key: string) => JSON.stringify(heartbeats[key])),
  };
  const prometheus = {
    instantVector: vi.fn(async (q: string) => {
      if (opts.dcgm === false) return [];
      if (q.includes('max_over_time')) return [{ metric: { gpu: '0' }, value: 9000 }];
      if (q.includes('FB_USED')) return [{ metric: { gpu: '0', UUID: UUID0, modelName: 'NVIDIA RTX 2000 Ada Generation' }, value: 8000 }];
      if (q.includes('FB_FREE')) return [{ metric: { gpu: '0' }, value: 8384 }];
      return [];
    }),
  };
  const conn: ConnectionFixture | null =
    opts.connection === null
      ? null
      : {
          enabled: true,
          token: 'glpat-x',
          baseUrl: 'https://git.taphuynh.dev',
          extraJson: { project: 'arca/hope-v2-deployment', env: 'dev' },
          ...opts.connection,
        };
  const row = conn
    ? {
        service: 'deployment',
        provider: 'gitlab',
        enabled: conn.enabled,
        baseUrl: conn.baseUrl,
        extraJson: conn.extraJson,
        encryptedApiKey: conn.token ? Buffer.from('vault:v1:cipher') : null,
      }
    : null;
  const connections = {
    findDefaultRow: vi.fn(async () => row),
    resolveCredential: vi.fn(async () => {
      const outcome = conn?.outcome ?? (!conn ? 'absent' : !conn.enabled ? 'denied' : conn.token ? 'resolved' : 'absent');
      return outcome === 'resolved'
        ? { outcome, apiKey: conn!.token!, baseUrl: conn!.baseUrl, extras: conn!.extraJson, funding: 'platform' }
        : { outcome };
    }),
  };
  const gitlab = opts.gitlab ?? fakeGitLab();
  const factory = vi.fn(() => gitlab);
  const emit = vi.fn();
  const cls = {
    get: vi.fn((key: string) =>
      key === 'user' ? { id: 'admin-1', roles: opts.roles ?? ['SUPER_ADMIN'] } : key === 'tenantId' ? opts.tenantId : undefined,
    ),
  };
  const fleet = new VllmFleetReader(effective as never, redis as never, prometheus as never);
  const service = new VllmPlacementService(
    fleet,
    effective as never,
    write as never,
    { emit } as never,
    cls as never,
    connections as never,
    factory,
    [],
  );
  return { service, write, gitlab, factory, emit, settings, connections, heartbeats, effective };
}

const refusal = async (p: Promise<unknown>) => {
  const error = await p.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  return { error: error as HttpException, body: (error as HttpException).getResponse() as Record<string, unknown> };
};
const actions = (emit: ReturnType<typeof vi.fn>) => emit.mock.calls.map((c) => (c[1] as { data: { action: string } }).data.action);

describe('platform-admin gate', () => {
  it('403 for a tenant admin or with a working tenant, before anything is read', async () => {
    for (const opts of [{ roles: ['TENANT_ADMIN'] }, { tenantId: '50000000-0000-0000-0000-000000000000' }]) {
      const { service, connections, factory } = build(opts);
      await expect(service.getView()).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.apply({ placement: TWO_REPLICAS })).rejects.toBeInstanceOf(ForbiddenException);
      expect(connections.resolveCredential).not.toHaveBeenCalled();
      expect(connections.findDefaultRow).not.toHaveBeenCalled();
      expect(factory).not.toHaveBeenCalled();
    }
  });
});

describe('apply — refusals before anything is written', () => {
  it('400 PLACEMENT_INVALID for a C-4 rule, 400 POOL_UNKNOWN for a pool vllm.pools does not declare', async () => {
    const { service, write } = build();
    expect((await refusal(service.apply({ placement: { asr: { instances: [{ gpu: 0, replicas: 9 }] } } }))).body).toMatchObject({
      code: 'PLACEMENT_INVALID',
    });
    const unknown = await refusal(service.apply({ placement: { ghost: { instances: [] } } }));
    expect(unknown.error).toBeInstanceOf(BadRequestException);
    expect(unknown.body).toMatchObject({ code: 'POOL_UNKNOWN', pools: ['ghost'] });
    expect(write.write).not.toHaveBeenCalled();
  });

  it('409 POOL_SERVICE_MISSING for a placed pool whose Service the repo base does not declare (C-4 amendment)', async () => {
    const { body, error } = await refusal(build().service.apply({ placement: { ...CURRENT, big: { instances: [{ gpu: 1, replicas: 1 }] } } }));
    expect(error).toBeInstanceOf(ConflictException);
    expect(body).toMatchObject({ code: 'POOL_SERVICE_MISSING', pools: ['big'], servicePools: ['asr', 'default'] });
    // a declared pool with no instances needs no Service
    await expect(build().service.apply({ placement: { ...TWO_REPLICAS, big: { instances: [] } } })).resolves.toMatchObject({ outcome: 'requested' });
  });

  it('409 GPU_CAPACITY_EXCEEDED for the cards of the new placement', async () => {
    const { body } = await refusal(
      build().service.apply({ placement: { asr: { instances: [{ gpu: 0, replicas: 2 }] }, default: { instances: [{ gpu: 0, replicas: 1 }] } } }),
    );
    expect(body).toMatchObject({ code: 'GPU_CAPACITY_EXCEEDED', cards: [{ gpu: 0, poolsGiB: 16 }] });
  });

  it('409 GPU_INVENTORY_UNAVAILABLE without DCGM unless force (audited)', async () => {
    expect((await refusal(build({ dcgm: false }).service.apply({ placement: TWO_REPLICAS }))).body).toMatchObject({
      code: 'GPU_INVENTORY_UNAVAILABLE',
    });
    const forced = build({ dcgm: false });
    await expect(forced.service.apply({ placement: TWO_REPLICAS, force: true })).resolves.toMatchObject({ capacity: 'forced', unavailableGpus: [0] });
    expect(forced.emit.mock.calls.at(-1)![1].data).toMatchObject({ action: 'vllm.placement.apply', force: true, unavailableGpus: [0] });
  });

  it.each([
    ['no connection row', null],
    ['a disabled connection', { enabled: false }],
    ['a connection with no token', { token: null }],
    ['a credential resolve that faulted', { outcome: 'unavailable' as const }],
  ])('503 PLACEMENT_CREDENTIAL_MISSING for %s, naming the console card; nothing written, GitLab never called', async (_label, connection) => {
    const { service, write, factory } = build({ connection });
    const { error, body } = await refusal(service.apply({ placement: TWO_REPLICAS }));
    expect(error.getStatus()).toBe(503);
    expect(body).toMatchObject({ code: 'PLACEMENT_CREDENTIAL_MISSING' });
    expect(String(body.message)).toContain('AI providers → Deployment repository (GitLab)');
    expect(write.write).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
  });

  it('reads the token from the SYSTEM deployment/gitlab connection, never from a tenant', async () => {
    const { service, connections } = build();
    await service.apply({ placement: TWO_REPLICAS });
    expect(connections.resolveCredential).toHaveBeenCalledWith('deployment', 'gitlab', '00000000-0000-0000-0000-000000000000');
    expect(connections.findDefaultRow).toHaveBeenCalledWith('deployment', 'gitlab', '00000000-0000-0000-0000-000000000000');
  });

  it('the repo coordinates are the connection`s baseUrl and extraJson.{project, env}', async () => {
    const { service, factory, gitlab } = build({
      connection: { baseUrl: 'https://gitlab.example.org', extraJson: { project: 'ops/deploy', env: 'staging' } },
      gitlab: fakeGitLab({}, renderPlacementFiles(CURRENT, 'staging')),
    });
    await service.apply({ placement: TWO_REPLICAS });
    expect(factory).toHaveBeenCalledWith({ baseUrl: 'https://gitlab.example.org', project: 'ops/deploy', env: 'staging' }, 'glpat-x');
    expect(gitlab.commit.mock.calls[0][0].actions[0].file_path).toContain('overlays/staging/vllm/');
  });

  it('409 PLACEMENT_IN_PROGRESS while the last request`s MR is still open', async () => {
    const status = { requestId: 'r0', status: 'committed', requestedAt: '2026-11-08T00:00:00.000Z', mergeRequestIid: 41, autoMergeSet: true };
    expect((await refusal(build({ status }).service.apply({ placement: TWO_REPLICAS }))).body).toMatchObject({
      code: 'PLACEMENT_IN_PROGRESS',
      requestId: 'r0',
    });
  });
});

describe('apply — one commit, one MR, auto-merge (OD-1, OD-2)', () => {
  it('writes the setting, commits only the changed files on vllm-placement/<id>, opens the MR to main, sets auto-merge and records `committed`', async () => {
    const { service, write, gitlab, factory, emit, settings } = build();
    const res = await service.apply({ placement: TWO_REPLICAS, reason: 'clinic load' });

    expect(factory).toHaveBeenCalledWith({ baseUrl: 'https://git.taphuynh.dev', project: 'arca/hope-v2-deployment', env: 'dev' }, 'glpat-x');
    expect(write.write).toHaveBeenCalledWith(VLLM_PLACEMENT_KEY, TWO_REPLICAS, { scope: 'system', expectedVersion: 1, managedBy: 'vllm-placement' });
    const requestId = res.request!.requestId;
    expect(gitlab.commit).toHaveBeenCalledTimes(1);
    expect(gitlab.commit.mock.calls[0][0]).toMatchObject({
      branch: `vllm-placement/${requestId}`,
      startBranch: 'main',
      actions: [
        {
          action: 'update',
          file_path: placementInstancePath('dev', 'asr', 0),
          content: renderPlacementFiles(TWO_REPLICAS, 'dev').get(placementInstancePath('dev', 'asr', 0)),
        },
      ],
    });
    expect(gitlab.createMergeRequest.mock.calls[0][0]).toMatchObject({ sourceBranch: `vllm-placement/${requestId}`, targetBranch: 'main' });
    expect(gitlab.setAutoMerge).toHaveBeenCalledWith(42);

    expect(res).toMatchObject({ outcome: 'requested', capacity: 'checked', checkedGpus: [0] });
    expect(res.request).toMatchObject({
      status: 'committed',
      branch: `vllm-placement/${requestId}`,
      commitSha: 'c0ffee',
      mergeRequestIid: 42,
      autoMergeSet: true,
      env: 'dev',
    });
    expect(settings[VLLM_PLACEMENT_STATUS_KEY]).toMatchObject({
      requestId,
      status: 'committed',
      podsAtRequest: ['hope-vllm-asr-gpu0-old'],
      placement: TWO_REPLICAS,
    });
    expect(actions(emit)).toContain('vllm.placement.apply');
    expect(emit.mock.calls.find((c) => c[1].data.action === 'vllm.placement.apply')![1].data).toMatchObject({
      requestId,
      reason: 'clinic load',
      mergeRequestIid: 42,
    });
  });

  it('auto-merge not possible yet: committed with autoMergeSet false (the status refresh retries it)', async () => {
    const gitlab = fakeGitLab({ setAutoMerge: vi.fn(async () => false) });
    const res = await build({ gitlab }).service.apply({ placement: TWO_REPLICAS });
    expect(res.request).toMatchObject({ status: 'committed', autoMergeSet: false });
  });

  it('the repo already matches: no commit, outcome `unchanged`', async () => {
    const { service, gitlab } = build();
    const res = await service.apply({ placement: CURRENT });
    expect(res).toMatchObject({ outcome: 'unchanged', actions: [] });
    expect(gitlab.commit).not.toHaveBeenCalled();
  });

  it('a GitLab failure is recorded `failed` with the reason and answered 502 PLACEMENT_GIT_FAILED', async () => {
    const gitlab = fakeGitLab({ commit: vi.fn(async () => Promise.reject(new GitLabError(403, 'commit', 'insufficient_scope'))) });
    const { service, settings } = build({ gitlab });
    const { error, body } = await refusal(service.apply({ placement: TWO_REPLICAS }));
    expect(error.getStatus()).toBe(502);
    expect(body).toMatchObject({ code: 'PLACEMENT_GIT_FAILED' });
    expect(settings[VLLM_PLACEMENT_STATUS_KEY]).toMatchObject({ status: 'failed', failureReason: expect.stringContaining('insufficient_scope') });
  });
});

describe('TASK-1178 F-1 — two concurrent applies cannot both pass the in-flight guard', () => {
  it('reads the status version BEFORE the record the in-flight guard checks, and the `requested` write CASes on it (412 for the loser)', async () => {
    const { service, write, effective } = build();
    // Each version read answers a later version, so a version read AFTER the guard's read is distinguishable.
    let n = 10;
    write.getBackingRowVersion.mockImplementation(async () => n++);
    await service.apply({ placement: TWO_REPLICAS, reason: 'clinic load' });

    const statusVersionReads = write.getBackingRowVersion.mock.calls
      .map((call, i) => ({ key: call[0], at: write.getBackingRowVersion.mock.invocationCallOrder[i]!, version: i + 10 }))
      .filter((read) => read.key === VLLM_PLACEMENT_STATUS_KEY);
    const statusReads = effective.resolveEffective.mock.calls
      .map((call, i) => ({ key: call[0], at: effective.resolveEffective.mock.invocationCallOrder[i]! }))
      .filter((read) => read.key === VLLM_PLACEMENT_STATUS_KEY);
    expect(statusVersionReads.length).toBeGreaterThan(0);
    expect(statusReads.length).toBeGreaterThan(0);
    expect(statusReads[0]!.at).toBeGreaterThan(statusVersionReads[0]!.at);

    const firstStatusWrite = write.write.mock.calls.find((call) => call[0] === VLLM_PLACEMENT_STATUS_KEY)!;
    expect((firstStatusWrite[1] as { status: string }).status).toBe('requested');
    expect(firstStatusWrite[2]).toMatchObject({ expectedVersion: statusVersionReads[0]!.version });
  });
});

describe('status lifecycle on read (requested → committed → merged → synced → running | failed)', () => {
  const committed = {
    requestId: 'r1',
    status: 'committed',
    requestedAt: '2026-11-08T00:00:00.000Z',
    branch: 'vllm-placement/r1',
    mergeRequestIid: 42,
    autoMergeSet: true,
    placement: TWO_REPLICAS,
    podsAtRequest: ['hope-vllm-asr-gpu0-old'],
  };

  it('a merged MR moves committed → merged', async () => {
    const gitlab = fakeGitLab({
      getMergeRequest: vi.fn(async () => ({ state: 'merged', mergeCommitSha: 'm1', pipelineStatus: 'success', webUrl: null })),
    });
    const { service, settings, emit } = build({ gitlab, status: committed });
    const view = await service.getView();
    expect(view.request).toMatchObject({ status: 'merged', mergeCommitSha: 'm1' });
    expect(settings[VLLM_PLACEMENT_STATUS_KEY]).toMatchObject({ status: 'merged' });
    expect(emit.mock.calls.at(-1)![1].data).toMatchObject({ action: 'vllm.placement.status', from: 'committed', to: 'merged', requestId: 'r1' });
  });

  it('a closed MR or a failed pipeline is `failed` with the reason', async () => {
    for (const [mr, reason] of [
      [{ state: 'closed', mergeCommitSha: null, pipelineStatus: null, webUrl: null }, /closed/],
      [{ state: 'opened', mergeCommitSha: null, pipelineStatus: 'failed', webUrl: null }, /CI/],
    ] as const) {
      const view = await build({ gitlab: fakeGitLab({ getMergeRequest: vi.fn(async () => mr) }), status: committed }).service.getView();
      expect(view.request).toMatchObject({ status: 'failed' });
      expect(view.request!.failureReason).toMatch(reason);
    }
  });

  // A CI failure is often fixed outside the console (a fix on main merged into the MR branch, a
  // pipeline retry). The request must follow its MR rather than stay `failed` forever (found on
  // dev, 2026-11-08: MR !2 merged while its request still read "Merged — failed").
  describe('a failed request keeps following its merge request', () => {
    const failedOnCi = {
      ...committed,
      status: 'failed',
      failureReason: 'The deployment repo CI did not pass (pipeline failed); the merge request was not merged.',
    };

    it('recovers to merged when the MR merged after the CI fix, and clears the stale reason', async () => {
      const gitlab = fakeGitLab({
        getMergeRequest: vi.fn(async () => ({ state: 'merged', mergeCommitSha: 'm2', pipelineStatus: 'success', webUrl: null })),
      });
      const { service, settings, emit } = build({ gitlab, status: failedOnCi });
      const view = await service.getView();
      expect(view.request).toMatchObject({ status: 'merged', mergeCommitSha: 'm2' });
      expect(view.request!.failureReason ?? null).toBeNull();
      expect(settings[VLLM_PLACEMENT_STATUS_KEY]).toMatchObject({ status: 'merged' });
      expect(emit.mock.calls.at(-1)![1].data).toMatchObject({ action: 'vllm.placement.status', from: 'failed', to: 'merged' });
    });

    it('goes back to committed and re-arms auto-merge when a new pipeline runs (GitLab cancelled it on the failure)', async () => {
      const gitlab = fakeGitLab({
        getMergeRequest: vi.fn(async () => ({ state: 'opened', mergeCommitSha: null, pipelineStatus: 'running', webUrl: null })),
      });
      const view = await build({ gitlab, status: { ...failedOnCi, autoMergeSet: true } }).service.getView();
      expect(gitlab.setAutoMerge).toHaveBeenCalledWith(42);
      expect(view.request).toMatchObject({ status: 'committed', autoMergeSet: true });
      expect(view.request!.failureReason ?? null).toBeNull();
    });

    it('stays failed while the pipeline is still failed, or when the MR was closed', async () => {
      for (const mr of [
        { state: 'opened', mergeCommitSha: null, pipelineStatus: 'failed', webUrl: null },
        { state: 'closed', mergeCommitSha: null, pipelineStatus: null, webUrl: null },
      ]) {
        const gitlab = fakeGitLab({ getMergeRequest: vi.fn(async () => mr) });
        const view = await build({ gitlab, status: failedOnCi }).service.getView();
        expect(view.request).toMatchObject({ status: 'failed' });
        expect(gitlab.setAutoMerge).not.toHaveBeenCalled();
      }
    });

    it('never re-checks a failure that has no merge request (GitLab refused the commit)', async () => {
      const gitlab = fakeGitLab();
      const { mergeRequestIid: _none, ...noMr } = failedOnCi;
      const view = await build({ gitlab, status: { ...noMr, failureReason: 'GitLab refused the change: insufficient_scope' } }).service.getView();
      expect(gitlab.getMergeRequest).not.toHaveBeenCalled();
      expect(view.request).toMatchObject({ status: 'failed' });
    });
  });

  it('an open MR without auto-merge gets it set on read', async () => {
    const gitlab = fakeGitLab();
    const view = await build({ gitlab, status: { ...committed, autoMergeSet: false } }).service.getView();
    expect(gitlab.setAutoMerge).toHaveBeenCalledWith(42);
    expect(view.request).toMatchObject({ status: 'committed', autoMergeSet: true });
  });

  it('merged → synced when the instance heartbeats change; → running when every instance reports its replicas and no stray pod is left', async () => {
    const merged = { ...committed, status: 'merged' };
    const hb = { ...V2, reloading: [] };
    // the old pod left and one new one reports: changed, but 1 of the 2 replicas
    const partial = build({ status: merged, heartbeats: { 'vllm:residency:asr:hope-vllm-asr-gpu0-new1': hb } });
    expect((await partial.service.getView()).request).toMatchObject({ status: 'synced' });

    const done = build({
      status: { ...merged, status: 'synced' },
      heartbeats: { 'vllm:residency:asr:hope-vllm-asr-gpu0-new1': hb, 'vllm:residency:asr:hope-vllm-asr-gpu0-new2': hb },
    });
    expect((await done.service.getView()).request).toMatchObject({ status: 'running' });

    const stray = build({
      status: { ...merged, status: 'synced' },
      heartbeats: {
        'vllm:residency:asr:hope-vllm-asr-gpu0-new1': hb,
        'vllm:residency:asr:hope-vllm-asr-gpu0-new2': hb,
        'vllm:residency:asr:hope-vllm-asr-legacy': hb,
      },
    });
    expect((await stray.service.getView()).request).toMatchObject({ status: 'synced' });
  });

  it('merged with nothing changed in the heartbeats stays merged', async () => {
    expect((await build({ status: { ...committed, status: 'merged' } }).service.getView()).request).toMatchObject({ status: 'merged' });
  });

  it('GitLab down on read: the view still answers, the status is unchanged', async () => {
    const gitlab = fakeGitLab({ getMergeRequest: vi.fn(async () => Promise.reject(new GitLabError(0, 'GET request', 'ECONNREFUSED'))) });
    const view = await build({ gitlab, status: committed }).service.getView();
    expect(view.request).toMatchObject({ status: 'committed' });
  });

  it('the view names the placement, Service pools and the credential`s state and coordinates (never the token)', async () => {
    const view = await build().service.getView();
    expect(view).toMatchObject({
      placement: CURRENT,
      servicePools: ['asr', 'default'],
      credential: { configured: true, enabled: true, baseUrl: 'https://git.taphuynh.dev', project: 'arca/hope-v2-deployment', env: 'dev' },
      request: null,
      statusSource: 'heartbeats',
    });
    expect(view).not.toHaveProperty('repo');
    expect(JSON.stringify(view)).not.toContain('glpat-x');
    expect(placementIndexPath('dev')).toBeTruthy();
  });

  it('the view says a missing, keyless or disabled connection is not usable', async () => {
    expect((await build({ connection: null }).service.getView()).credential).toEqual({
      configured: false,
      enabled: false,
      baseUrl: null,
      project: null,
      env: null,
    });
    expect((await build({ connection: { token: null } }).service.getView()).credential).toMatchObject({
      configured: false,
      enabled: true,
      project: 'arca/hope-v2-deployment',
    });
    expect((await build({ connection: { enabled: false } }).service.getView()).credential).toMatchObject({ configured: true, enabled: false });
  });

  it('a committed request is not refreshed from GitLab while the credential is unusable', async () => {
    const { service, factory } = build({ connection: { enabled: false }, status: committed });
    expect((await service.getView()).request).toMatchObject({ status: 'committed' });
    expect(factory).not.toHaveBeenCalled();
  });
});
