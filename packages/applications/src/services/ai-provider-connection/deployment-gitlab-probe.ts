/**
 * TASK-1165 lane T — the "Test connection" check for the SYSTEM `deployment:gitlab` connection, the
 * project access token the vLLM placement service commits to the deployment repo with.
 *
 * Two GitLab reads, both with the token in `PRIVATE-TOKEN` and nowhere else:
 *   1. `GET /api/v4/personal_access_tokens/self` — answers for project and group access tokens too:
 *      whether it is active, revoked, when it expires, and its scopes.
 *   2. `GET /api/v4/projects/:urlencoded(project)` — whether the token can see the repo.
 *
 * OK only when the token is active and unexpired, carries BOTH `api` (merge requests, auto-merge)
 * and `write_repository` (the commit), and the project is visible. Every other answer is one
 * precise reason. Stateless: the HTTP client is a parameter, and nothing is kept between calls.
 */

/** The scopes the placement flow needs: `write_repository` for the commit, `api` for the MR and its auto-merge. */
export const DEPLOYMENT_GITLAB_REQUIRED_SCOPES = ['api', 'write_repository'] as const;

/** The part of a response this check reads. */
export interface GitLabProbeResponse {
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
}

export type GitLabProbeFetch = (url: string, init: { method: string; headers: Record<string, string> }) => Promise<GitLabProbeResponse>;

export interface GitLabDeploymentCheck {
  ok: boolean;
  message: string;
  probe: 'auth';
}

interface TokenSelf {
  active?: unknown;
  revoked?: unknown;
  expires_at?: unknown;
  scopes?: unknown;
}

export async function checkGitLabDeploymentToken(input: {
  baseUrl: string;
  project: string;
  token: string;
  fetch: GitLabProbeFetch;
  now?: Date;
}): Promise<GitLabDeploymentCheck> {
  const api = `${input.baseUrl.replace(/\/+$/, '')}/api/v4`;
  const get = (path: string) => input.fetch(`${api}${path}`, { method: 'GET', headers: { 'PRIVATE-TOKEN': input.token } });
  const fail = (message: string): GitLabDeploymentCheck => ({ ok: false, message, probe: 'auth' });

  try {
    const selfRes = await get('/personal_access_tokens/self');
    if (selfRes.status === 401) return fail('Rejected — GitLab does not accept this token (401)');
    if (!selfRes.ok) return fail(`GitLab answered ${selfRes.status} when asked about this token`);
    const self = ((await readJson(selfRes)) ?? {}) as TokenSelf;

    if (self.revoked === true) return fail('Revoked — this token was revoked in GitLab');
    const expiresAt = typeof self.expires_at === 'string' && self.expires_at ? self.expires_at : null;
    const today = (input.now ?? new Date()).toISOString().slice(0, 10);
    // GitLab expires a token at the START of its `expires_at` day.
    if (expiresAt && expiresAt <= today) return fail(`Expired — the token expired on ${expiresAt}`);
    if (self.active === false) return fail('Expired — GitLab reports this token as no longer active');

    const scopes = Array.isArray(self.scopes) ? self.scopes.filter((s): s is string => typeof s === 'string') : [];
    const missing = DEPLOYMENT_GITLAB_REQUIRED_SCOPES.filter((scope) => !scopes.includes(scope));
    if (missing.length > 0) {
      const has = scopes.length > 0 ? scopes.join(', ') : 'none';
      return fail(`Missing scope${missing.length > 1 ? 's' : ''} ${missing.join(', ')} — the token has ${has}`);
    }

    const projectRes = await get(`/projects/${encodeURIComponent(input.project)}`);
    if (projectRes.status === 404 || projectRes.status === 403) {
      return fail(`Project not found — ${input.project} does not exist or this token cannot see it`);
    }
    if (projectRes.status === 401) return fail('Rejected — GitLab does not accept this token (401)');
    if (!projectRes.ok) return fail(`GitLab answered ${projectRes.status} when asked for ${input.project}`);

    return {
      ok: true,
      message: `Connected — token active (${expiresAt ? `expires ${expiresAt}` : 'no expiry'}) with api and write_repository; ${input.project} is visible`,
      probe: 'auth',
    };
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).split(input.token).join('[redacted]');
    return fail(`Could not reach GitLab: ${detail}`);
  }
}

async function readJson(response: GitLabProbeResponse): Promise<unknown> {
  if (typeof response.json !== 'function') return null;
  // swallow-ok: a non-JSON body reads as no facts; every decision above checks fields, so it fails closed.
  return response.json().catch(() => null);
}
