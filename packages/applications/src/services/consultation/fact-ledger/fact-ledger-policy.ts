import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConsultationRepository } from '@arcaai/domains';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { ExpectedNoteTemplateService } from '../note-composition/expected-note-template.service';
import { FACT_LEDGER_AGENT_SLUG } from './fact-ledger.schema';
import { INHERIT_FACT_LEDGER, type FactLedgerOpinion } from './fact-ledger-opinion';

export { factLedgerOpinionOf, type FactLedgerOpinion, type FactLedgerMode } from './fact-ledger-opinion';

/** TASK-1177 — the switch: tenant → SYSTEM → default on. Declared in `consultation-note-composition.descriptors.ts`. */
export const FACT_LEDGER_ENABLED_KEY = 'consultation.factLedger.enabled';

/** Who decided: the governing workflow, a tenant row, the SYSTEM row, or nobody (built-in default). */
export type FactLedgerPolicySource = 'workflow' | 'tenant' | 'system' | 'default';

export interface FactLedgerPolicy {
  /** Whether the encounters get a ledger when they stop (the note may still build one on demand). */
  enabled: boolean;
  source: FactLedgerPolicySource;
  /** The tenant agent that extracts the ledger. */
  extractorAgentSlug: string;
  /** The governing workflow the opinion was read from; `null` when none governs or it was unreadable. */
  workflowDefinitionSlug: string | null;
}

/**
 * TASK-1177 — whether a consultation's encounters get a fact ledger, and which agent extracts it.
 *
 * Order (owner decisions OD-1, OD-2, 2026-11-11): the consultation's governing workflow
 * (`graph.settings.factLedger.mode`: `on` / `off`; `inherit` defers) → the
 * `consultation.factLedger.enabled` setting for the consultation's tenant → the SYSTEM row → on.
 * Department control is the workflow assigned to the department. The workflow is tenant-owned
 * content, so its opinion is the most specific one the tenant holds; SYSTEM is only ever the
 * cascade's own widening on absence (`00-project-context.md` rule 2).
 *
 * NEVER throws: a failed workflow read falls through to the cascade, and a failed or malformed
 * cascade read is the default (on), which is today's behaviour.
 */
@Injectable()
export class FactLedgerPolicyService {
  private readonly logger = new Logger(FactLedgerPolicyService.name);

  constructor(
    @Optional() @Inject(ConsultationRepository) private readonly consultations?: Pick<ConsultationRepository, 'findById'>,
    @Optional() @Inject(ExpectedNoteTemplateService) private readonly workflows?: Pick<ExpectedNoteTemplateService, 'factLedgerForConsultation'>,
    @Optional() @Inject(EffectiveSettingsService) private readonly settings?: Pick<EffectiveSettingsService, 'resolveEffective'>,
  ) {}

  async resolve(input: { tenantId: string; consultationId: string }): Promise<FactLedgerPolicy> {
    const { opinion, workflowDefinitionSlug } = await this.workflowOpinion(input.consultationId);
    const extractorAgentSlug = opinion.extractorAgentSlug ?? FACT_LEDGER_AGENT_SLUG;
    if (opinion.mode !== 'inherit') {
      return { enabled: opinion.mode === 'on', source: 'workflow', extractorAgentSlug, workflowDefinitionSlug };
    }
    return { ...(await this.cascade(input.tenantId)), extractorAgentSlug, workflowDefinitionSlug };
  }

  private async workflowOpinion(consultationId: string): Promise<{ opinion: FactLedgerOpinion; workflowDefinitionSlug: string | null }> {
    const none = { opinion: { ...INHERIT_FACT_LEDGER }, workflowDefinitionSlug: null };
    if (!this.consultations || !this.workflows) return none;
    try {
      const consultation = await this.consultations.findById(consultationId);
      if (!consultation) return none;
      return await this.workflows.factLedgerForConsultation(consultation);
    } catch (error) {
      this.logger.warn({
        message: "Fact-ledger workflow opinion unresolved — the tenant's setting decides",
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return none;
    }
  }

  private async cascade(tenantId: string): Promise<{ enabled: boolean; source: FactLedgerPolicySource }> {
    if (!this.settings) return { enabled: true, source: 'default' };
    try {
      const { value, sourceScope } = await this.settings.resolveEffective(FACT_LEDGER_ENABLED_KEY, { tenantId });
      if (typeof value !== 'boolean') return { enabled: true, source: 'default' };
      const source: FactLedgerPolicySource = sourceScope === 'tenant' ? 'tenant' : sourceScope === 'system' ? 'system' : 'default';
      return { enabled: value, source };
    } catch (error) {
      this.logger.warn({
        message: 'Fact-ledger switch unresolved — on (the default)',
        error: error instanceof Error ? error.message : String(error),
      });
      return { enabled: true, source: 'default' };
    }
  }
}
