import { GuardrailPolicyServiceModule } from '@arcaai/applications';
import { Module } from '@nestjs/common';
import { GuardrailMetricsController } from './guardrail-metrics.controller';
import { GuardrailModelSelectionController } from './guardrail-model-selection.controller';
import { GuardrailPolicyController } from './guardrail-policy.controller';

/** TASK-1050 W2h, TASK-1161 — `admin/guardrail/{policy-keys,judge-models,judge-lanes,dry-run,metrics,model-selection}`. */
@Module({
  imports: [GuardrailPolicyServiceModule],
  controllers: [GuardrailPolicyController, GuardrailMetricsController, GuardrailModelSelectionController],
})
export class GuardrailPolicyModule {}
