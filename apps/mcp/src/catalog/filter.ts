import { holdsAnyScope } from './scope-match.js';
import type { Actor, HopeAction } from './types.js';

/**
 * Actions this actor may attempt.
 *
 * A tenant admin does not see platform-only routes. A service account does
 * not see API-key-only routes, and an API key does not see the admin plane.
 * Scope matching is the same OR the gateway uses. The gateway still enforces
 * the bound principal's abilities on the call itself.
 */
export function visibleActions(actions: readonly HopeAction[], actor: Actor): HopeAction[] {
  return actions.filter((action) => actionVisible(action, actor));
}

export function actionVisible(action: HopeAction, actor: Actor): boolean {
  if (actor.tier === 'tenant-admin' && action.tier === 'platform') return false;

  if (actor.credential === 'service-account') {
    if (action.credential === 'api-key') return false;
    return holdsAnyScope('service-account', actor.scopes, action.svcScopes);
  }

  if (action.credential === 'service-account') return false;
  return holdsAnyScope('api-key', actor.scopes, action.apiKeyScopes);
}
