import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConsultationRepository } from '@arcaai/domains';
import type { AgentNoteSwitch } from '@arcaai/workflow-contract';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { NOTE_CITATIONS_ENABLED_KEY } from '../../settings-registry/descriptors/consultation-note-composition.descriptors';
import { ExpectedNoteTemplateService } from './expected-note-template.service';
import { NoteAgentOpinionService } from './note-agent-opinion.service';
import type { NoteAgentRef } from './note-switches';

export type NoteCitationPolicySource = 'workflow' | 'agent' | 'tenant' | 'system' | 'default';

export interface NoteCitationPolicy {
  /** Whether the stored note keeps its inline source citations. */
  enabled: boolean;
  source: NoteCitationPolicySource;
}

const DEFAULT_POLICY: NoteCitationPolicy = Object.freeze({ enabled: true, source: 'default' });

/**
 * TASK-1183 (issue #104, OD-3/OD-4) — whether a consultation's stored note keeps its inline citations.
 *
 * Order: the governing workflow (`graph.settings.citations.mode`) → its agents
 * (`parameters.note.citations`; OD-6 every agent, any off wins) → `consultation.note.citations.enabled` for the tenant → SYSTEM → on.
 * Off never changes what the model writes or what the checks read: the note is stripped only when
 * it is stored (`stripNoteCitations`).
 *
 * NEVER throws: every failed read falls through to the next layer, and the last fallback is on,
 * which is the note as it was before the switch existed.
 */
@Injectable()
export class NoteCitationPolicyService {
  private readonly logger = new Logger(NoteCitationPolicyService.name);

  constructor(
    @Optional() @Inject(ConsultationRepository) private readonly consultations?: Pick<ConsultationRepository, 'findById'>,
    @Optional() @Inject(ExpectedNoteTemplateService) private readonly workflows?: Pick<ExpectedNoteTemplateService, 'citationsForConsultation'>,
    @Optional() @Inject(EffectiveSettingsService) private readonly settings?: Pick<EffectiveSettingsService, 'resolveEffective'>,
    @Optional() @Inject(NoteAgentOpinionService) private readonly noteAgents?: Pick<NoteAgentOpinionService, 'read'>,
  ) {}

  async resolve(input: { tenantId: string; consultationId: string }): Promise<NoteCitationPolicy> {
    const { mode, noteAgents } = await this.workflowOpinion(input.consultationId);
    if (mode !== 'inherit') return { enabled: mode === 'on', source: 'workflow' };
    const agentSwitch = await this.agentOpinion(input.tenantId, noteAgents);
    if (agentSwitch !== 'inherit') return { enabled: agentSwitch === 'on', source: 'agent' };
    return this.cascade(input.tenantId);
  }

  private async workflowOpinion(consultationId: string): Promise<{ mode: AgentNoteSwitch; noteAgents: NoteAgentRef[] }> {
    const none = { mode: 'inherit' as const, noteAgents: [] as NoteAgentRef[] };
    if (!this.consultations || !this.workflows) return none;
    try {
      const consultation = await this.consultations.findById(consultationId);
      if (!consultation) return none;
      const { mode, noteAgents } = await this.workflows.citationsForConsultation(consultation);
      return { mode, noteAgents: noteAgents ?? [] };
    } catch (error) {
      this.logger.warn({ message: 'Note-citation workflow opinion unresolved — the next layer decides', consultationId, error: errorText(error) });
      return none;
    }
  }

  private async agentOpinion(tenantId: string, noteAgents: readonly NoteAgentRef[]): Promise<AgentNoteSwitch> {
    if (noteAgents.length === 0 || !this.noteAgents) return 'inherit';
    try {
      return (await this.noteAgents.read(tenantId, noteAgents)).citations;
    } catch (error) {
      this.logger.warn({
        message: 'Note-citation agent opinion unresolved — the next layer decides',
        agentSlugs: noteAgents.map((ref) => ref.slug),
        error: errorText(error),
      });
      return 'inherit';
    }
  }

  private async cascade(tenantId: string): Promise<NoteCitationPolicy> {
    if (!this.settings) return DEFAULT_POLICY;
    try {
      const { value, sourceScope } = await this.settings.resolveEffective(NOTE_CITATIONS_ENABLED_KEY, { tenantId });
      if (typeof value !== 'boolean') return DEFAULT_POLICY;
      return { enabled: value, source: sourceScope === 'tenant' ? 'tenant' : sourceScope === 'system' ? 'system' : 'default' };
    } catch (error) {
      this.logger.warn({ message: 'Note-citation switch unresolved — on (the default)', error: errorText(error) });
      return DEFAULT_POLICY;
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
