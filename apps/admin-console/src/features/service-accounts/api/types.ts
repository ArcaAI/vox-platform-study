/**
 * `admin/service-accounts` — the platform-issued machine identity exchanged at
 * `POST /auth/service-token` for an `X-Service-Account-Token`. Not a User row:
 * the "Service account" switch on Create user only flags a password user.
 */
export interface ServiceAccount {
  id: string;
  tenantId: string;
  clientId: string;
  displayName: string;
  description?: string | null;
  scopes: string[];
  allowedTenantIds?: string[] | null;
  allowedIps?: string[] | null;
  superAdmin: boolean;
  tokenTtlSeconds: number;
  credentialsRef: string;
  rotationOverlapActive: boolean;
  previousCredentialExpiresAt?: string | null;
  rotatedAt?: string | null;
  lastUsedAt?: string | null;
  resourceStatus: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** POST create and POST :id/rotate — clientSecret is shown exactly once. */
export interface ServiceAccountSecret extends ServiceAccount {
  clientSecret: string;
  provisionAt: string;
}

/** `GET admin/service-accounts/scopes` rows. */
export interface ServiceAccountScope {
  scope: string;
  description: string;
  category: string;
}

export interface CreateServiceAccountRequest {
  displayName: string;
  description?: string;
  scopes: string[];
  tenantId?: string;
  allowedTenantIds?: string[];
  allowedIps?: string[];
  superAdmin?: boolean;
  tokenTtlSeconds?: number;
}

export type UpdateServiceAccountRequest = Partial<Omit<CreateServiceAccountRequest, 'tenantId'>>;
