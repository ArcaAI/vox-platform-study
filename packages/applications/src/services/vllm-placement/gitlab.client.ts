import type { PlacementCommitAction } from './vllm-placement.render';

/**
 * TASK-1165 OD-1 / OD-2 — the minimal GitLab REST v4 client the placement service writes the
 * deployment repo through: read the overlay, ONE commit that also creates the branch
 * (`start_branch`), an MR to the target branch, and auto-merge when the pipeline succeeds. The
 * project access token travels only in `PRIVATE-TOKEN` and never appears in an error.
 */

export class GitLabError extends Error {
  constructor(
    readonly status: number,
    readonly operation: string,
    detail: string,
  ) {
    super(`GitLab ${operation} failed (${status}): ${detail}`);
    this.name = 'GitLabError';
  }
}

export interface GitLabTreeEntry {
  path: string;
  type: string;
}

export interface GitLabMergeRequestState {
  state: string;
  mergeCommitSha: string | null;
  pipelineStatus: string | null;
  webUrl: string | null;
}

/** What the placement service needs from GitLab (a fake implements it in tests). */
export interface GitLabClientPort {
  listTree(path: string, ref: string): Promise<GitLabTreeEntry[]>;
  getFile(path: string, ref: string): Promise<string | null>;
  commit(input: { branch: string; startBranch: string; message: string; actions: PlacementCommitAction[] }): Promise<{ sha: string }>;
  createMergeRequest(input: {
    sourceBranch: string;
    targetBranch: string;
    title: string;
    description: string;
  }): Promise<{ iid: number; webUrl: string | null }>;
  /** `false` when the MR cannot be set to auto-merge YET (no pipeline yet); other failures throw. */
  setAutoMerge(iid: number): Promise<boolean>;
  getMergeRequest(iid: number): Promise<GitLabMergeRequestState>;
}

type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<Response>;

const TIMEOUT_MS = 15_000;
/** GitLab answers these to a merge/auto-merge request while the MR has no pipeline yet. */
const NOT_YET_MERGEABLE = new Set([405, 406, 422]);

export class GitLabClient implements GitLabClientPort {
  private readonly api: string;
  private readonly projectId: string;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: { baseUrl: string; project: string; token: string; fetch?: FetchLike }) {
    this.api = `${options.baseUrl.replace(/\/+$/, '')}/api/v4`;
    this.projectId = encodeURIComponent(options.project);
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
  }

  async listTree(path: string, ref: string): Promise<GitLabTreeEntry[]> {
    const entries: GitLabTreeEntry[] = [];
    let page = '1';
    while (page) {
      const query = `path=${encodeURIComponent(path)}&ref=${encodeURIComponent(ref)}&recursive=true&per_page=100&page=${page}`;
      const res = await this.request('GET', `/repository/tree?${query}`);
      if (res.status === 404) return [];
      await this.assertOk(res, 'tree read');
      const body = (await res.json()) as Array<{ path: string; type: string }>;
      entries.push(...body.map((e) => ({ path: e.path, type: e.type })));
      page = res.headers.get('x-next-page') ?? '';
    }
    return entries;
  }

  async getFile(path: string, ref: string): Promise<string | null> {
    const res = await this.request('GET', `/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`);
    if (res.status === 404) return null;
    await this.assertOk(res, 'file read');
    return res.text();
  }

  async commit(input: { branch: string; startBranch: string; message: string; actions: PlacementCommitAction[] }): Promise<{ sha: string }> {
    const res = await this.request('POST', '/repository/commits', {
      branch: input.branch,
      start_branch: input.startBranch,
      commit_message: input.message,
      actions: input.actions,
    });
    await this.assertOk(res, 'commit');
    const body = (await res.json()) as { id: string };
    return { sha: body.id };
  }

  async createMergeRequest(input: {
    sourceBranch: string;
    targetBranch: string;
    title: string;
    description: string;
  }): Promise<{ iid: number; webUrl: string | null }> {
    const res = await this.request('POST', '/merge_requests', {
      source_branch: input.sourceBranch,
      target_branch: input.targetBranch,
      title: input.title,
      description: input.description,
      remove_source_branch: true,
    });
    await this.assertOk(res, 'merge request create');
    const body = (await res.json()) as { iid: number; web_url?: string };
    return { iid: body.iid, webUrl: body.web_url ?? null };
  }

  async setAutoMerge(iid: number): Promise<boolean> {
    // `merge_when_pipeline_succeeds` (GitLab < 17.11) and `auto_merge` (17.11+) — the server ignores the one it does not know.
    const res = await this.request('PUT', `/merge_requests/${iid}/merge`, {
      merge_when_pipeline_succeeds: true,
      auto_merge: true,
      should_remove_source_branch: true,
    });
    if (NOT_YET_MERGEABLE.has(res.status)) return false;
    await this.assertOk(res, 'auto-merge');
    return true;
  }

  async getMergeRequest(iid: number): Promise<GitLabMergeRequestState> {
    const res = await this.request('GET', `/merge_requests/${iid}`);
    await this.assertOk(res, 'merge request read');
    const body = (await res.json()) as {
      state: string;
      merge_commit_sha?: string | null;
      web_url?: string;
      head_pipeline?: { status?: string } | null;
    };
    return {
      state: body.state,
      mergeCommitSha: body.merge_commit_sha ?? null,
      pipelineStatus: body.head_pipeline?.status ?? null,
      webUrl: body.web_url ?? null,
    };
  }

  private async request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { 'PRIVATE-TOKEN': this.options.token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    try {
      return await this.fetchImpl(`${this.api}/projects/${this.projectId}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new GitLabError(0, `${method} request`, error instanceof Error ? error.message : String(error));
    }
  }

  private async assertOk(res: Response, operation: string): Promise<void> {
    if (res.ok) return;
    let detail = res.statusText || 'error';
    try {
      const text = await res.text();
      const parsed = JSON.parse(text) as { message?: unknown; error?: unknown };
      detail = typeof parsed.message === 'string' ? parsed.message : JSON.stringify(parsed.message ?? parsed.error ?? parsed);
    } catch {
      // swallow-ok: a non-JSON error body; the status text is the detail.
    }
    throw new GitLabError(res.status, operation, detail.split(this.options.token).join('[redacted]'));
  }
}
