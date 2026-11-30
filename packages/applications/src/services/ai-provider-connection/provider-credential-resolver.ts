import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import {
  AiModelRepository,
  AiProviderConnectionRepository,
  InferenceEngineRepository,
  ResourceStatusType,
  SYSTEM_TENANT_ID,
  TenantAiOptOutRepository,
  TenantRepository,
} from '@arcaai/domains';
import { QuotaExceededException } from '@arcaai/exceptions';
import { ClsService } from 'nestjs-cls';
import { EligibilityGateUnavailableException, EngineServingReader, ModelAvailabilityReader, TenantModelGate } from '../ai-model/model-availability';
import { AiProviderConnectionService } from './ai-provider-connection.service';
import { PLATFORM_DEFAULT_CAPABILITY } from './assert-provider-available';
import { ProviderService, isCloudByoProvider, isSlugAddressedSystemRow, isTenantSelfHostProvider, mayTenantHold } from './constants';
import { ProviderFunding, ProviderOverride, ResolveConnectionOptions } from './IProviderConnectionService';
import { ProviderVetoedException } from './provider-vetoed.exception';
import { ProviderSpendMeter } from '../provider-spend-cap/provider-spend-meter';

/**
 * ONE resolved credential, with the identity of the row that supplied it.
 *
 * `override` is the wire-shaped entry the Python adapters consume (plaintext
 * key material — gateway-side only, never serialised to a client).
 * `fundingTier` is DERIVED from the row (`tenant` = the caller's BYO row,
 * `platform` = the SYSTEM default) and is what the usage ledger stamps
 * `AiDeploymentKind` / `AiCostBasis` from. `connectionId` lets a consumer
 * record WHICH connection served (an agent invocation, a workflow run) without
 * ever holding the row.
 */
export interface ResolvedProviderBinding {
  override: ProviderOverride;
  fundingTier: ProviderFunding;
  connectionId: string;
}

/**
 * TASK-862 — THE provider credential resolver.
 *
 * The single entry point for "give me the credential that serves
 * `(service, provider)` for tenant T": the request fold (text/tts), the STT
 * pull, the harness per-activity route and — after TASK-863 — the
 * `AgentResolverService` all resolve through this contract, so tenant-vs-SYSTEM
 * precedence, the veto, the entitlement gate and derived funding are decided in
 * exactly one place.
 *
 * Contract (`resolve`):
 *   - with `options.connectionId` (TASK-958 D-3 — the model row names the
 *     connection): THAT row serves, or the call fails closed. It is never
 *     widened to the tenant's default or to the platform; an id outside the two
 *     tiers this tenant may read is a `NotFoundException` (404-over-403), and a
 *     disabled or keyless one is `null` (the caller's chain walks on);
 *   - the tenant's DEFAULT connection for the provider, ENABLED + keyed, wins;
 *     the SYSTEM tier is not consulted. A NAMED SIBLING is never reached by
 *     provider name — only by id;
 *   - ABSENCE (no tenant row, or an enabled-but-keyless one) widens to the
 *     SYSTEM row — subject to the platform-default entitlement for CLOUD
 *     providers; a self-host SYSTEM row is platform infrastructure and always
 *     resolves;
 *   - a DISABLED tenant row throws `ProviderVetoedException` (409) — fail
 *     closed, never another tier, never another provider;
 *   - a cloud provider whose SYSTEM tier the entitlement gate suppressed throws
 *     `QuotaExceededException` (403, `featurePlatformDefaultCredential`);
 *   - TASK-1150 — a tenant's OWN self-hosted endpoint answers `null` while
 *     `tenantSelfHostedInference.enabled` is off for that tenant, whether the row
 *     was saved before or after it went off, so the caller's chain walks on.
 *     TASK-1166 — the switch governs the tenant's OWN rows only: a built-in
 *     (SYSTEM) `openai-compatible` connection named by id keeps serving, and a
 *     slug-addressed SYSTEM sibling is never a by-name fallback;
 *   - TASK-1166 OD-13 — a SUSPENDED connection named by id answers `null` (the
 *     chain walks on; only the platform restores it), and a SUSPENDED tenant
 *     DEFAULT cloud row blocks the provider like a veto (`ProviderVetoedException`):
 *     the platform credential never takes over;
 *   - `null` = no row at either tier holds a credential. What that means is
 *     the CALLER's decision (a public model hub proceeds unauthenticated; an
 *     LLM agent fails closed).
 *
 * The tier reads and the decrypt stay on `AiProviderConnectionService`
 * (`cascadeRows` / `toOverrideEntry`) — this class owns only the
 * one-credential precedence rule on top of them, so the request fold and this
 * resolver cannot disagree about who wins.
 */
@Injectable()
export class ProviderCredentialResolver {
  private readonly logger = new Logger(ProviderCredentialResolver.name);

  constructor(
    private readonly connections: AiProviderConnectionService,
    // TASK-1166 — the suspended-row reads (OD-13) and the per-tenant model gate (D-3). All
    // `@Optional()` and TRAILING so every positional construction keeps its arity; production DI
    // supplies them from `CoreDatabaseModule`, which the providing module already imports.
    @Optional() private readonly connectionRepository?: AiProviderConnectionRepository,
    @Optional() private readonly tenantRepository?: TenantRepository,
    @Optional() private readonly optOutRepository?: TenantAiOptOutRepository,
    @Optional() private readonly modelRepository?: AiModelRepository,
    // TASK-1188 C-5 — the engine registry rows behind a candidate's serving connection. Optional and
    // trailing like the four above; absent ⇒ `availabilityFor` fails closed (503).
    @Optional() private readonly engineRepository?: InferenceEngineRepository,
    // TASK-1188 C-5 — pins the engine reads (SYSTEM rows only) to a nested SYSTEM scope, so a gate
    // opened where the CLS store holds no tenant (a SYSTEM job, a service-token route) still reads them.
    @Optional() private readonly cls?: ClsService,
    // TASK-1188 C-4 — the tenant's reached provider spend caps (`SPEND_CAP_REACHED`). Optional and
    // trailing like the others; absent ⇒ `availabilityFor` fails closed (503).
    @Optional() private readonly spendMeter?: ProviderSpendMeter,
  ) {}

  /**
   * TASK-1166 — the gate an inference resolution holds for ONE tenant: plan, opt-outs and
   * suspended connections loaded once, built-in rows read in batches.
   * TASK-1188 C-5 — plus the engine behind each candidate's serving connection
   * (`ENGINE_NOT_REGISTERED` / `ENGINE_UNHEALTHY`), read in batches; those are SYSTEM rows, read in a
   * nested SYSTEM-pinned scope (a copy of the caller's, which is left untouched).
   * TASK-1188 Phase 2 follow-up — FAILS CLOSED: a repository that is not wired (including the engine
   * registry) is a 503 `ELIGIBILITY_GATE_UNAVAILABLE`, never a gate that admits everything.
   * TASK-1188 C-4 — plus the tenant's reached spend caps (`SPEND_CAP_REACHED`), read once with the
   * context (cached per tenant by the meter); an unwired meter fails closed the same way.
   */
  async availabilityFor(tenantId: string): Promise<TenantModelGate> {
    if (
      !this.connectionRepository ||
      !this.tenantRepository ||
      !this.optOutRepository ||
      !this.modelRepository ||
      !this.engineRepository ||
      !this.spendMeter
    ) {
      throw new EligibilityGateUnavailableException('ProviderCredentialResolver.availabilityFor: a gate repository is not wired');
    }
    const reader = new ModelAvailabilityReader({
      tenants: this.tenantRepository,
      optOuts: this.optOutRepository as never,
      connections: this.connectionRepository as never,
      models: this.modelRepository as never,
      spendCaps: this.spendMeter,
    });
    const cls = this.cls;
    const engines = new EngineServingReader({
      connections: this.connectionRepository as never,
      engines: this.engineRepository,
      ...(cls
        ? {
            runInScope: <T>(fn: () => Promise<T>) =>
              cls.run(async () => {
                cls.set('tenantId', SYSTEM_TENANT_ID);
                return fn();
              }),
          }
        : {}),
    });
    return new TenantModelGate(await reader.load(tenantId), reader, engines);
  }

  async resolve(
    service: ProviderService,
    provider: string,
    tenantId: string,
    options?: ResolveConnectionOptions,
  ): Promise<ResolvedProviderBinding | null> {
    this.connections.assertResolvable(service, provider, tenantId);

    const { tenantRows, systemRows, vetoed, platformDefault } = await this.connections.cascadeRows(service, tenantId, provider);

    // R4 — the veto fails CLOSED before anything is decrypted.
    //
    // TASK-958 — ahead of the by-id branch deliberately: the veto is cast by the
    // tenant's DEFAULT connection and blocks the PROVIDER, so a binding that
    // names an enabled sibling does not reopen it (D-6).
    if (vetoed.has(provider)) {
      throw new ProviderVetoedException(service, provider, tenantId);
    }

    const isCloud = isCloudByoProvider(service, provider);
    // TASK-1150 — a cloud vendor is not the only thing a tenant may hold.
    const tenantMayHold = mayTenantHold(service, provider);

    // TASK-1150 7c — the withdrawal reaches saved connections too. TASK-1166 (W1 gap) — it reaches
    // the tenant's OWN endpoints only: a built-in SYSTEM connection is platform infrastructure.
    const selfHost = isTenantSelfHostProvider(service, provider);
    const selfHostedOff = selfHost && tenantId !== SYSTEM_TENANT_ID && !this.connections.isSelfHostedInferenceEnabled(tenantId);
    const skipOwnSelfHosted = (): null => {
      this.logger.warn({ message: 'Self-hosted connection not used', tenantId, service, provider, reason: 'tenant-self-hosted-inference-off' });
      return null;
    };

    // TASK-958 D-3 — "the model row names the connection". With an id the
    // cascade is NOT walked: that row serves, or the candidate fails closed and
    // the caller's fallback chain walks on. Widening here would spend a
    // different vendor account than the one the binding named.
    if (options?.connectionId) {
      const row = [...tenantRows, ...systemRows].find((r) => r.id === options.connectionId);
      if (!row) {
        // TASK-1166 OD-13 — a SUSPENDED row is invisible to the tier reads, but it is this
        // tenant's: skipped, so the chain walks on. Only the platform restores it.
        if (await this.isSuspended(options.connectionId, tenantId)) {
          this.logger.warn({ message: 'Suspended connection not used', tenantId, service, provider, reason: 'connection-suspended' });
          return null;
        }
        // Not in the two tiers this tenant may read ⇒ no such connection, or
        // someone else's. 404 either way (the house posture), never 403.
        throw new NotFoundException(`No connection row '${options.connectionId}' for provider '${provider}' (service '${service}').`);
      }
      if (row.tenantId !== SYSTEM_TENANT_ID && selfHostedOff) return skipOwnSelfHosted();
      if (!row.enabled || !row.encryptedApiKey) return null;
      if (row.tenantId !== SYSTEM_TENANT_ID && !tenantMayHold) return null;
      const named = await this.connections.toOverrideEntry(row, service);
      return named ? { override: named, fundingTier: named.funding, connectionId: row.id } : null;
    }

    // The tenant's own self-hosted rows are skipped below; say so once.
    if (selfHostedOff && tenantRows.length > 0) skipOwnSelfHosted();

    // TASK-1166 OD-13 — a SUSPENDED tenant DEFAULT row of a CLOUD vendor is the tenant's account,
    // stopped by the platform: the provider is blocked like a veto, and the platform credential
    // never takes over. (A self-hosted default merely stops serving: there is no platform row.)
    if (isCloud && tenantId !== SYSTEM_TENANT_ID && !tenantRows.some((r) => r.isDefault) && (await this.hasSuspendedDefault(service, provider, tenantId))) {
      this.logger.warn({ message: 'Provider blocked: the tenant default connection is suspended', tenantId, service, provider, reason: 'connection-suspended' });
      throw new ProviderVetoedException(service, provider, tenantId);
    }

    for (const [tier, rows] of [
      ['tenant', tenantRows],
      ['system', systemRows],
    ] as const) {
      for (const row of rows) {
        // A keyless or disabled row carries nothing to inject — treated as
        // ABSENT at both tiers (an enabled-but-keyless tenant row is an
        // incomplete setup, not a veto).
        if (!row.enabled || !row.encryptedApiKey) continue;
        // C5 — a tenant may only OWN what `mayTenantHold` says. Enforced at read
        // time as well as at the write guard, so a row that predates the guard
        // cannot become a credential.
        if (tier === 'tenant' && !tenantMayHold) continue;
        if (tier === 'tenant' && selfHostedOff) continue;
        // TASK-1166 (OD-1) — a slug-addressed SYSTEM sibling serves only the models declared on it.
        if (tier === 'system' && isSlugAddressedSystemRow(service, row.provider)) continue;
        // TASK-958 — by PROVIDER NAME, exactly one tenant row may answer: the
        // DEFAULT. A sibling is reachable only through `options.connectionId`.
        if (tier === 'tenant' && !row.isDefault) continue;
        const entry = await this.connections.toOverrideEntry(row, service);
        // A decrypt failure is a FAULT on that one credential (logged by the
        // service, never a veto): keep walking so the next tier may serve.
        if (!entry) continue;
        return { override: entry, fundingTier: entry.funding, connectionId: row.id };
      }
    }

    // R6 — the gate governs platform SPEND on a VENDOR account, so it denies a
    // CLOUD provider only; a self-host SYSTEM row was never suppressed.
    if (platformDefault?.entitlementSuppressed && isCloud) {
      throw new QuotaExceededException(
        `This tenant is not entitled to the platform-provided credential for '${provider}' (${service}). ` +
          'Bring your own credential for this provider, or ask your account owner to enable the platform-default entitlement.',
        { capability: PLATFORM_DEFAULT_CAPABILITY, limit: 0, used: 0, requested: 1 },
      );
    }

    return null;
  }
  private async isSuspended(connectionId: string, tenantId: string): Promise<boolean> {
    if (!this.connectionRepository) return false;
    const rows = await this.connectionRepository.findAll({ filters: { id: connectionId, tenantId, resourceStatus: ResourceStatusType.SUSPENDED } as never });
    return rows.length > 0;
  }

  private async hasSuspendedDefault(service: ProviderService, provider: string, tenantId: string): Promise<boolean> {
    if (!this.connectionRepository) return false;
    const rows = await this.connectionRepository.findAll({
      filters: { tenantId, service, defaultForProvider: provider, resourceStatus: ResourceStatusType.SUSPENDED } as never,
    });
    return rows.length > 0;
  }
}
