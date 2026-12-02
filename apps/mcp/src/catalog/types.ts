/** Which credential class may call the route. Admin routes are service-account only. */
export type ActionCredential = 'service-account' | 'api-key' | 'both';

/**
 * `platform` routes require a platform-wide ability (`manage:all` and the same
 * subject on every other declared permission). `tenant` routes are the ones a
 * tenant admin can hold.
 */
export type ActionTier = 'platform' | 'tenant';

export interface HopeAction {
  id: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  controller: string;
  handler: string;
  area: string;
  tier: ActionTier;
  credential: ActionCredential;
  svcScopes: string[];
  apiKeyScopes: string[];
  requiresIfMatch: boolean;
  permissions: string[];
  permissionMode: 'AND' | 'OR';
}

/** One row of `apps/api/route-manifest.json`. */
export interface ManifestRoute {
  controller: string;
  handler: string;
  method: string;
  path: string;
  svcScopes?: string[];
  forbidServiceAccount?: boolean;
  apiKeyForbidden?: boolean;
  apiKeyScopes?: string[];
  requiredPermissions?: string[][];
  isPublic?: boolean;
  permissionMode?: string;
  requiresIfMatch?: boolean;
  apiExcluded?: boolean;
}

export type ActorTier = 'platform-admin' | 'tenant-admin';
export type CredentialKind = 'service-account' | 'api-key';

export interface Actor {
  tier: ActorTier;
  credential: CredentialKind;
  /** Scopes the credential holds. Service-account scopes come from token exchange. */
  scopes: string[];
  /** Working tenant bound to this session. `null` when the call stays on the key's own tenant or SYSTEM. */
  tenantId: string | null;
}
