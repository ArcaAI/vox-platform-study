import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { EgressPolicyService } from '../../common/egress';
import { CommonServiceModule } from '../baseServices/common.service.module';
import { EntitlementsServiceModule } from '../entitlements/entitlements.service.module';
import { IProviderConnectionService } from './IProviderConnectionService';
import { AiProviderConnectionService } from './ai-provider-connection.service';
import { ProviderCredentialResolver } from './provider-credential-resolver';
import { ProviderConnectionProbe } from './provider-connection-probe';
import { AiProviderConnectionGovernanceServiceModule } from './governance/ai-provider-connection-governance.service.module';
// TASK-1188 C-4 — the spend meter behind the gate's SPEND_CAP_REACHED (a leaf: database + price book).
import { ProviderSpendMeterModule } from '../provider-spend-cap/provider-spend-meter.module';

// `IProviderConnectionService` and the deprecated `IAiProviderConnectionService`
// alias are the SAME symbol value, so registering the token once resolves both
// `@Inject(IProviderConnectionService)` and the legacy `@Inject(IAiProviderConnectionService)`
// (text-proxy) until it is repointed.
@Module({
  // `EntitlementsServiceModule` supplies the platform-default gate
  // . It is the ONLY consumer-visible reason this module grew an
  // import: without it the resolver denies the SYSTEM credential tier outright
  // (fail-closed), which is correct but silently disables the cascade.
  // TASK-1166 (D-2) — `AiProviderConnectionGovernanceServiceModule` supplies the reason rule, the action log
  // and the OD-10 enable check the PUT / DELETE / GET paths call. It imports nothing that imports this
  // module, so there is no cycle.
  imports: [
    CommonServiceModule,
    CoreDatabaseModule,
    EntitlementsServiceModule,
    AiProviderConnectionGovernanceServiceModule,
    ProviderSpendMeterModule,
  ],
  providers: [
    // TASK-1150 — the save-time check on a tenant `baseUrl`. Its `IAppSettingsService` comes from
    // CommonServiceModule. An absent policy refuses every tenant endpoint, so it is provided here.
    EgressPolicyService,
    AiProviderConnectionService,
    {
      provide: IProviderConnectionService,
      // useExisting, not useClass — useClass would construct a second
      // AiProviderConnectionService instance instead of aliasing the one
      // above. It holds no credential cache of its own (resolution goes
      // through Vault/repositories per call), so the duplicate was
      // harmless, but aliasing is free.
      useExisting: AiProviderConnectionService,
    },
    // TASK-862 — the one-credential resolver agents/workflows consume, and the
    // ephemeral test-connection probe behind `POST admin/providers/:service/:provider/test`.
    ProviderCredentialResolver,
    ProviderConnectionProbe,
  ],
  exports: [IProviderConnectionService, AiProviderConnectionService, ProviderCredentialResolver, ProviderConnectionProbe],
})
export class AiProviderConnectionServiceModule {}
