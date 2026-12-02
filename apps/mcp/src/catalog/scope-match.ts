/**
 * Scope matching copied from the gateway so the tool list matches what the
 * call will be allowed to attempt.
 *
 * Service accounts: `hasServiceAccountScope` in
 * `packages/applications/src/services/serviceAccount/service-account-scopes.registry.ts`.
 * There is no bare `*` grant.
 *
 * API keys: `ApiKeyService.hasScope`. A bare `*` grants every scope.
 */

export function hasServiceAccountScope(heldScopes: readonly string[] | null | undefined, requiredScope: string): boolean {
  if (!heldScopes || heldScopes.length === 0) return false;
  if (!requiredScope.startsWith('svc:')) return false;

  return heldScopes.some((scope) => {
    if (!scope.startsWith('svc:')) return false;
    if (requiredScope === scope) return true;
    if (requiredScope.startsWith(`${scope}:`)) return true;
    if (scope.endsWith(':*') && requiredScope.startsWith(scope.slice(0, -1))) return true;
    return false;
  });
}

export function hasApiKeyScope(heldScopes: readonly string[] | null | undefined, requiredScope: string): boolean {
  if (!heldScopes || heldScopes.length === 0) return false;
  if (heldScopes.includes('*')) return true;

  return heldScopes.some((scope) => {
    if (requiredScope === scope) return true;
    if (requiredScope.startsWith(`${scope}:`)) return true;
    if (scope.endsWith(':*') && requiredScope.startsWith(scope.slice(0, -1))) return true;
    return false;
  });
}

/** A route's declared scopes are OR: any one match admits the credential. */
export function holdsAnyScope(credential: 'service-account' | 'api-key', heldScopes: readonly string[], requiredScopes: readonly string[]): boolean {
  const match = credential === 'service-account' ? hasServiceAccountScope : hasApiKeyScope;
  return requiredScopes.some((scope) => match(heldScopes, scope));
}
