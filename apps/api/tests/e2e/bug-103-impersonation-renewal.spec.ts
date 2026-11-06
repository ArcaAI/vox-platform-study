/**
 * BUG-103 — an expired act-as token can be renewed by the operator who started it, against the live gateway.
 * The token here really expires: the 10s floor is the shortest mint the route accepts.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { SEEDED_USERS, DEFAULT_TENANT_KEY, loginUser } from '../../../../tests/helpers';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as Record<string, unknown>;

let operatorToken: string;
let operatorId: string;
let expiredToken: string;

const mint = async (request: APIRequestContext, expiresInSeconds?: number) => {
  const res = await request.post(`/api/v1/admin/users/${SEEDED_USERS.doctor.id}/impersonate`, {
    headers: bearer(operatorToken),
    data: { reason: 'bug-103 renewal e2e', ...(expiresInSeconds ? { expiresInSeconds } : {}) },
  });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { token: string }).token;
};

const renew = (request: APIRequestContext, callerToken: string, impersonationToken: string) =>
  request.post('/api/v1/auth/impersonate/renew', { headers: bearer(callerToken), data: { impersonationToken } });

test.describe.serial('BUG-103 — POST auth/impersonate/renew', () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(60_000);
    const operator = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, DEFAULT_TENANT_KEY);
    expect(operator, 'super_admin login failed — is the stack seeded?').toBeTruthy();
    operatorToken = operator!.token;
    operatorId = operator!.user.id;

    expiredToken = await mint(request, 10);
    await new Promise((r) => setTimeout(r, 12_000));
    const dead = await request.get('/api/v1/auth/me', { headers: bearer(expiredToken) });
    expect(dead.status(), 'the token has really expired').toBe(401);
  });

  test('the operator renews an expired token and keeps acting as the same user', async ({ request }) => {
    const res = await renew(request, operatorToken, expiredToken);
    expect(res.status()).toBe(200);
    const { token, expiresAt } = (await res.json()) as { token: string; expiresAt: string };
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    const me = await request.get('/api/v1/auth/me', { headers: bearer(token) });
    expect(me.status()).toBe(200);
    expect(JSON.stringify(await me.json())).toContain(SEEDED_USERS.doctor.id);

    const before = claimsOf(expiredToken);
    const after = claimsOf(token);
    expect(after.id).toBe(SEEDED_USERS.doctor.id);
    expect(after.impersonatedBy).toBe(operatorId);
    expect(after.impersonationStartedAt, 'the original start time survives renewal').toBe(before.impersonationStartedAt ?? before.iat);
  });

  test('renewal is force-audited', async ({ request }) => {
    const deadline = Date.now() + 20_000;
    let found = false;
    while (!found && Date.now() < deadline) {
      const params = new URLSearchParams({ limit: '50', sort: 'createdAt:desc', userId: operatorId, resourceType: 'User', action: 'READ' });
      const res = await request.get(`/api/v1/admin/audit-logs?${params.toString()}`, { headers: bearer(operatorToken) });
      found = (await res.text()).includes('USER_IMPERSONATION_RENEWED');
      if (!found) await new Promise((r) => setTimeout(r, 1500));
    }
    expect(found, 'forced USER_IMPERSONATION_RENEWED row').toBe(true);
  });

  test('an act-as token cannot extend itself', async ({ request }) => {
    const token = await mint(request);
    expect((await renew(request, token, token)).status()).toBe(403);
  });

  test('another operator cannot renew it', async ({ request }) => {
    const other = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(other).toBeTruthy();
    expect((await renew(request, other!.token, expiredToken)).status()).toBe(403);
  });

  test('a revoked impersonation stays ended', async ({ request }) => {
    const token = await mint(request);
    const revoke = await request.post('/api/v1/auth/revoke-impersonation', { headers: bearer(token) });
    expect(revoke.status()).toBe(200);
    expect((await renew(request, operatorToken, token)).status()).toBe(403);
  });

  test('a token that is not an act-as token is refused', async ({ request }) => {
    expect((await renew(request, operatorToken, operatorToken)).status()).toBe(403);
  });
});
