import { AiProviderConnectionServiceModule, ProviderHealthServiceModule } from '@arcaai/applications';
import { Module } from '@nestjs/common';
import { ProviderConnectionController } from './ai-provider-connection.controller';

/**
 * AiProviderConnectionModule — mounts the unified `/admin/providers` surface
 * (`ProviderConnectionController`, keyed by service+provider, plus the
 * TASK-862 test-connection probe). The legacy `/admin/ai-providers` LLM-only
 * alias was removed by TASK-862 (deprecation register: R1 marked, R3 removed —
 * removed early because no console caller remained). The controller delegates
 * to the unified provider-connection service (tenant→SYSTEM resolution, the
 * cloud-BYO tenant-lane rule, Vault-encrypted keys, OCC row writes) from
 * `@arcaai/applications`; `ClsService` resolves from its global module.
 *
 * TASK-1166 (AC-D7): `ProviderHealthServiceModule` runs the scheduled provider health sweep. It is
 * imported HERE only, so the sweep runs in the API process and never in a worker app; a Redis
 * `SET NX EX` lock keeps it to one run at a time across API replicas.
 */
@Module({
  imports: [AiProviderConnectionServiceModule, ProviderHealthServiceModule],
  controllers: [ProviderConnectionController],
})
export class AiProviderConnectionModule {}
