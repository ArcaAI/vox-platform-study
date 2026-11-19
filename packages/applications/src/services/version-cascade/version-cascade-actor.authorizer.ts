import { Injectable, Optional } from '@nestjs/common';
import { ApiKeyRepository, ApiKeyStatus, ResourceStatusType, ServiceAccountRepository } from '@arcaai/domains';
import { PolicyEngine } from '../../authorization/policy.engine';
import { serviceAccountPolicyRules } from '../serviceAccount/service-account-scopes.registry';
import type { VersionCascadeActor } from './IVersionCascadeQueue';

export type VersionCascadeSubject = 'Agent' | 'WorkflowDefinition';

/** The API-key scope that lets a key manage each subject (`apikey-scopes.registry.ts`). */
const API_KEY_MANAGE_SCOPE: Readonly<Record<VersionCascadeSubject, string>> = Object.freeze({
  Agent: 'admin:agent:manage',
  WorkflowDefinition: 'admin:workflow-definition:manage',
});

/**
 * TASK-1182 review S1 (OD-12, owner 2026-11-18) — may the actor that approved a prompt or activated
 * an agent manage the lineages the cascade would move? RE-RESOLVED in the worker from the actor's id
 * and the trigger tenant, with the same rules the gateway applies to that credential class; the job
 * payload carries an identity, never a permission.
 *
 * | Actor | Allowed when |
 * |---|---|
 * | user | `PolicyEngine.buildAbility({ userId, tenantId })` can `manage` the subject |
 * | API key | ACTIVE, unexpired, of this tenant, holds the subject's admin scope (`ApiKeyService.hasScope` matching: exact, parent, `*`), AND its bound human may manage it |
 * | service account | ENABLED, may act on this tenant (its own; a platform account only on its allow-list), and its `svc:*` scopes imply `manage` on the subject |
 *
 * Anything unresolvable is `false` (fail closed: the lineage is held, never moved). A database error
 * propagates, so the job retries rather than holding on a transient fault.
 */
@Injectable()
export class VersionCascadeActorAuthorizer {
  constructor(
    @Optional() private readonly policyEngine?: PolicyEngine,
    @Optional() private readonly apiKeys?: ApiKeyRepository,
    @Optional() private readonly serviceAccounts?: ServiceAccountRepository,
  ) {}

  async canManage(actor: VersionCascadeActor, tenantId: string, subject: VersionCascadeSubject): Promise<boolean> {
    if (!this.policyEngine) return false;
    switch (actor.type) {
      case 'user':
        return this.userCan(actor.id, tenantId, subject);
      case 'apiKey':
        return this.apiKeyCan(actor.id, tenantId, subject);
      case 'serviceAccount':
        return this.serviceAccountCan(actor.id, tenantId, subject);
      default:
        return false;
    }
  }

  private async userCan(userId: string, tenantId: string, subject: VersionCascadeSubject): Promise<boolean> {
    const ability = await this.policyEngine!.buildAbility({ userId, tenantId });
    return ability.can('manage', subject);
  }

  private async apiKeyCan(id: string, tenantId: string, subject: VersionCascadeSubject): Promise<boolean> {
    const key = await this.apiKeys?.findByIdOrNull(id);
    if (!key || key.tenantId !== tenantId || key.keyStatus !== ApiKeyStatus.ACTIVE) return false;
    if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) return false;
    if (!grantsScope(key.scopes, API_KEY_MANAGE_SCOPE[subject])) return false;
    // A credential never exceeds its human (05-nestjs-api.md §Invariants).
    return typeof key.userId === 'string' && key.userId.length > 0 ? this.userCan(key.userId, tenantId, subject) : false;
  }

  private async serviceAccountCan(id: string, tenantId: string, subject: VersionCascadeSubject): Promise<boolean> {
    const account = await this.serviceAccounts?.findByIdOrNull(id);
    if (!account || account.resourceStatus !== ResourceStatusType.ENABLED) return false;
    const mayActOnTenant = account.isPlatformAccount ? (account.allowedTenantIds ?? []).includes(tenantId) : account.tenantId === tenantId;
    if (!mayActOnTenant) return false;
    return this.policyEngine!.buildAbilityFromRules(serviceAccountPolicyRules(account.scopes) as never).can('manage', subject);
  }
}

/** `ApiKeyService.hasScope`'s matching, on a stored scope list: `*`, an exact scope, or a parent scope. */
function grantsScope(scopes: unknown, required: string): boolean {
  if (!Array.isArray(scopes)) return false;
  return scopes.some((scope) => typeof scope === 'string' && (scope === '*' || scope === required || required.startsWith(`${scope}:`)));
}
