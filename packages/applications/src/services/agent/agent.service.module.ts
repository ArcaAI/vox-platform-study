import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ConfigModule } from '@nestjs/config';
import { CoreDatabaseModule } from '@arcaai/domains';
import { AuthorizationModule } from '../../authorization/authorization.module';
import { CommonServiceModule } from '../baseServices';
import { AgentAssignmentServiceModule } from '../agent-assignment/agent-assignment.service.module';
import { AiProviderConnectionServiceModule } from '../ai-provider-connection/ai-provider-connection.service.module';
import { TextRequestServiceModule } from '../text-request/text-request.service.module';
import { ConsultationContextSchemaServiceModule } from '../consultation-context-schema/consultation-context-schema.service.module';
import { InferenceReadinessServiceModule } from '../ai-readiness/inference-readiness.service.module';
import { EntitlementsServiceModule } from '../entitlements/entitlements.service.module';
import { UsageLedgerServiceModule } from '../usageLedger/usage-ledger.service.module';
import { ContextUserIdentityServiceModule } from '../user/identity';
import { DocumentTemplateServiceModule } from '../document-template/document-template.service.module';
import { GovernedPromptServiceModule } from '../governed-prompt/governed-prompt.service.module';
import { AiRoutingPolicyServiceModule } from '../ai-routing-policy/ai-routing-policy.service.module';
import { EffectiveSettingsModule } from '../settings-registry/effective-settings.module';
import { RunMetricsServiceModule } from '../run-metrics/run-metrics.service.module';
import { AgentDraftTestService } from './agent-draft-test.service';
import { AgentInvocationService } from './agent-invocation.service';
import { ContextMedicalJudgeServiceModule } from '../guardrail-context-judge/context-medical-judge.service.module';
import { AgentResolverService } from './agent-resolver.service';
import { AgentService } from './agent.service';
import { AgentUsageService } from './agent-usage.service';
import { TextAgentResolverService } from './text-agent-resolver.service';
import { AgentVersionResolverService } from './agent-version-resolver.service';
import { IAgentService } from './IAgentService';
import { VersionCascadeQueueModule } from '../version-cascade/version-cascade.queue.module';

/**
 * Agent DI module (TASK-863): authoring (`AgentService`), the one resolution
 * (`AgentResolverService`) and execution preparation (`AgentInvocationService`).
 * TASK-884 added clone / export / import / sync to `AgentService`.
 */
@Module({
  imports: [
    CommonServiceModule,
    CoreDatabaseModule,
    ConfigModule,
    HttpModule,
    AgentAssignmentServiceModule,
    AiProviderConnectionServiceModule,
    // TASK-884 — `PolicyEngine`, which is what lets `syncToTenants` answer "does this caller
    // hold manage:Agent in that OTHER tenant?" from the service. The module is @Global, but it
    // is named here for the same reason `AgentPromotionServiceModule` names it: the dependency
    // is load-bearing, and an implicit global is not a record of that.
    AuthorizationModule,
    TextRequestServiceModule,
    // TASK-890 L8. Named rather than left to an @Optional() absence, because each one has a
    // behavioural consequence when it is missing and "the publish gate quietly stopped checking
    // the context pin" is not a state anyone would notice:
    //   · context schemas — the agent's pin resolves and its payload schema is frozen (§3.4)
    //   · readiness       — the advisory MODEL_NOT_READY warning (§3.12)
    //   · entitlements    — the `monthlyLlmTokens` precheck a non-dry draft test makes (OD-E)
    //   · usage ledger    — the `generate.stream` / `AGENT_TEST` record (§3.13)
    ConsultationContextSchemaServiceModule,
    InferenceReadinessServiceModule,
    EntitlementsServiceModule,
    UsageLedgerServiceModule,
    // TASK-950 (D-5/D-6) — `IContextUserIdentityService`, which `AgentInvocationService`
    // uses to turn a schema-declared staff identifier into a tenant user on a MACHINE
    // invocation. Named here for the same reason the four above are: the injection is
    // `@Optional()` so a minimal fixture still constructs, and an unnamed module would
    // mean a published agent with an identity marker quietly answering 503 in production.
    ContextUserIdentityServiceModule,
    // TASK-1036 OD-7 / OD-22 — `AgentResolverService` resolves the agent's document template to
    // its LATEST servable version on every resolve. Named for the same reason as the modules
    // above: the injection is `@Optional()`, and an unnamed module would quietly serve the
    // platform shape for every agent that names a template.
    DocumentTemplateServiceModule,
    // TASK-1047 D2 — `IGovernedPromptRegistry`: publish screens every instruction piece by guardrail
    // and refuses on any finding (OD-4). Named for the same reason as the modules above.
    GovernedPromptServiceModule,
    // TASK-1048 — `TenantSettingsService`: the platform default speaker-embedding model the advisory
    // ASR prerequisite findings read. @Optional() in the service, named here so it is never silently absent.
    EffectiveSettingsModule,
    // TASK-1059 C-0 — `IContextMedicalJudgeService`: `AgentInvocationService` judges the caller's
    // narrative input before it is combined with the prompt. A leaf module: no cycle.
    ContextMedicalJudgeServiceModule,
    // TASK-1083 — `RunMetricsService`: server-measured latency / ttft / cost estimate on a finalized draft test.
    RunMetricsServiceModule,
    // TASK-1150 — tiers 2 and 3 of the text chain: `TextAgentResolverService` reads the task election.
    AiRoutingPolicyServiceModule,
    // TASK-1182 Phase C (P-21) — an activation enqueues the version cascade. Enqueue half only: no cycle.
    VersionCascadeQueueModule,
  ],
  providers: [
    AgentService,
    // TASK-890 §3.8 — the draft-test TRANSPORT (TEXT client, quota precheck, ledger record).
    // `AgentService` decides what to run; this runs it.
    AgentDraftTestService,
    AgentResolverService,
    // TASK-1182 P-5 — the ONE pinned-version resolver, shared by the harness route and the realtime lane.
    AgentVersionResolverService,
    TextAgentResolverService,
    AgentInvocationService,
    AgentUsageService,
    { provide: IAgentService, useExisting: AgentService },
  ],
  exports: [
    IAgentService,
    AgentService,
    AgentDraftTestService,
    AgentResolverService,
    AgentVersionResolverService,
    TextAgentResolverService,
    AgentInvocationService,
    AgentUsageService,
  ],
})
export class AgentServiceModule {}
