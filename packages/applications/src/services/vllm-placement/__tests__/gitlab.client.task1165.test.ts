import { describe, expect, it, vi } from 'vitest';
import { GitLabClient, GitLabError } from '../gitlab.client';

/**
 * TASK-1165 OD-1 / OD-2 — the minimal GitLab REST client the placement service commits through,
 * tested against a fake HTTP: one commit on a new branch (`start_branch`), an MR to `main`, and
 * auto-merge when the pipeline succeeds. The token travels only in `PRIVATE-TOKEN`.
 */

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

function fakeFetch(routes: Array<[method: string, pathPrefix: string, status: number, body: unknown, headers?: Record<string, string>]>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined });
    const path = url.replace('https://git.example.dev/api/v4', '');
    const route = routes.find(([m, p]) => m === method && path.startsWith(p));
    if (!route) return new Response('not found', { status: 404 });
    const [, , status, body, headers] = route;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  });
  return { fetch, calls };
}

const P = '/projects/arca%2Fhope-v2-deployment';
const client = (fetch: unknown) =>
  new GitLabClient({ baseUrl: 'https://git.example.dev/', project: 'arca/hope-v2-deployment', token: 'glpat-secret', fetch: fetch as never });

describe('GitLabClient', () => {
  it('lists a tree recursively across pages, and an absent path is an empty tree', async () => {
    const { fetch, calls } = fakeFetch([
      [
        'GET',
        `${P}/repository/tree?path=deployment%2Fk8s&ref=main&recursive=true&per_page=100&page=1`,
        200,
        [{ path: 'a', type: 'blob' }],
        { 'x-next-page': '2' },
      ],
      [
        'GET',
        `${P}/repository/tree?path=deployment%2Fk8s&ref=main&recursive=true&per_page=100&page=2`,
        200,
        [{ path: 'b', type: 'tree' }],
        { 'x-next-page': '' },
      ],
    ]);
    expect(await client(fetch).listTree('deployment/k8s', 'main')).toEqual([
      { path: 'a', type: 'blob' },
      { path: 'b', type: 'tree' },
    ]);
    expect(calls[0].headers['PRIVATE-TOKEN']).toBe('glpat-secret');
    expect(await client(fakeFetch([]).fetch).listTree('missing', 'main')).toEqual([]);
  });

  it('reads a raw file, null when it does not exist', async () => {
    const { fetch, calls } = fakeFetch([['GET', `${P}/repository/files/deployment%2Fk8s%2Fx.yaml/raw?ref=main`, 200, 'content: 1\n']]);
    expect(await client(fetch).getFile('deployment/k8s/x.yaml', 'main')).toBe('content: 1\n');
    expect(calls[0].url).toContain('/repository/files/deployment%2Fk8s%2Fx.yaml/raw?ref=main');
    expect(await client(fakeFetch([]).fetch).getFile('nope', 'main')).toBeNull();
  });

  it('makes ONE commit that also creates the branch from main', async () => {
    const { fetch, calls } = fakeFetch([['POST', `${P}/repository/commits`, 201, { id: 'abc123', web_url: 'https://git/x' }]]);
    const actions = [{ action: 'create' as const, file_path: 'a', content: 'b' }];
    expect(await client(fetch).commit({ branch: 'vllm-placement/r1', startBranch: 'main', message: 'm', actions })).toEqual({ sha: 'abc123' });
    expect(calls[0]).toMatchObject({ method: 'POST', body: { branch: 'vllm-placement/r1', start_branch: 'main', commit_message: 'm', actions } });
    expect(calls[0].headers['Content-Type']).toBe('application/json');
  });

  it('opens an MR to main that removes its branch, and sets auto-merge on pipeline success', async () => {
    const { fetch, calls } = fakeFetch([
      ['POST', `${P}/merge_requests`, 201, { iid: 7, web_url: 'https://git/mr/7' }],
      ['PUT', `${P}/merge_requests/7/merge`, 200, { state: 'opened', merge_when_pipeline_succeeds: true }],
    ]);
    const c = client(fetch);
    expect(await c.createMergeRequest({ sourceBranch: 'vllm-placement/r1', targetBranch: 'main', title: 't', description: 'd' })).toEqual({
      iid: 7,
      webUrl: 'https://git/mr/7',
    });
    expect(calls[0].body).toEqual({
      source_branch: 'vllm-placement/r1',
      target_branch: 'main',
      title: 't',
      description: 'd',
      remove_source_branch: true,
    });
    expect(await c.setAutoMerge(7)).toBe(true);
    expect(calls[1].body).toEqual({ merge_when_pipeline_succeeds: true, auto_merge: true, should_remove_source_branch: true });
  });

  it('auto-merge not possible YET (no pipeline: 405 / 406 / 422) is false, not an error', async () => {
    for (const status of [405, 406, 422]) {
      expect(await client(fakeFetch([['PUT', `${P}/merge_requests/7/merge`, status, { message: 'not yet' }]]).fetch).setAutoMerge(7)).toBe(false);
    }
  });

  it('reads an MR`s state, merge commit and pipeline status', async () => {
    const { fetch } = fakeFetch([
      ['GET', `${P}/merge_requests/7`, 200, { state: 'merged', merge_commit_sha: 'm1', web_url: 'u', head_pipeline: { status: 'success' } }],
    ]);
    expect(await client(fetch).getMergeRequest(7)).toEqual({ state: 'merged', mergeCommitSha: 'm1', pipelineStatus: 'success', webUrl: 'u' });
  });

  it('a failure is a GitLabError with the status and GitLab`s message, never the token', async () => {
    const { fetch } = fakeFetch([['POST', `${P}/repository/commits`, 400, { message: 'A file with this name already exists' }]]);
    const error = await client(fetch)
      .commit({ branch: 'b', startBranch: 'main', message: 'm', actions: [] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitLabError);
    expect(error).toMatchObject({ status: 400 });
    expect((error as Error).message).toContain('A file with this name already exists');
    expect((error as Error).message).not.toContain('glpat-secret');
  });
});
