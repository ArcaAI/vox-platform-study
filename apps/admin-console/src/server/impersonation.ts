import 'server-only';
import { createHash } from 'node:crypto';
import { gatewayUrl } from '@/server/gateway';
import { refreshSession } from '@/server/refresh';
import { getSession, setSession, type SessionPayload } from '@/server/session';

/** How long a settled renewal keeps answering callers that still hold the token it replaced. */
const RENEWAL_MEMO_MS = 30_000;

/**
 * Keyed by the act-as token being replaced: a page load 401s a dozen calls at once, and they should
 * share one renewal. Only that token's holder can reach its entry.
 */
const renewals = new Map<string, { token: Promise<string | null>; expiresAt: number }>();

async function requestRenewal(operatorToken: string, impersonationToken: string): Promise<Response> {
  return fetch(gatewayUrl('auth/impersonate/renew'), {
    method: 'POST',
    headers: { authorization: `Bearer ${operatorToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ impersonationToken }),
    cache: 'no-store',
    redirect: 'manual',
  });
}

async function renew(session: SessionPayload, impersonationToken: string): Promise<string | null> {
  let response = await requestRenewal(session.accessToken, impersonationToken);
  if (response.status === 401) {
    // The operator's own token lapsed: rotate it and ask once more.
    const refreshed = await refreshSession(session);
    if (!refreshed) return null;
    response = await requestRenewal(refreshed.accessToken, impersonationToken);
  }
  if (!response.ok) return null;
  return ((await response.json()) as { token: string }).token;
}

/**
 * Replaces the session's act-as token and reseals the cookie (BUG-103, OD-1), keeping the same
 * target. Returns null when the gateway refuses. The caller decides what ending means; nothing
 * here ever falls back to the operator's identity.
 */
export async function renewImpersonation(session: SessionPayload): Promise<SessionPayload | null> {
  const impersonationToken = session.impersonation?.accessToken;
  if (!impersonationToken) return null;

  const now = Date.now();
  for (const [key, entry] of renewals) {
    if (entry.expiresAt <= now) renewals.delete(key);
  }
  const key = createHash('sha256').update(impersonationToken).digest('hex');
  let entry = renewals.get(key);
  if (!entry) {
    entry = { token: renew(session, impersonationToken), expiresAt: now + RENEWAL_MEMO_MS };
    renewals.set(key, entry);
    entry.token.catch(() => renewals.delete(key));
  }
  const token = await entry.token;
  if (!token) return null;

  // Reread: the operator's tokens may have rotated during the renewal.
  const current = (await getSession()) ?? session;
  if (!current.impersonation) return null;
  const updated: SessionPayload = { ...current, impersonation: { ...current.impersonation, accessToken: token } };
  await setSession(updated);
  return updated;
}
