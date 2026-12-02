import { Inject, Injectable, Logger } from '@nestjs/common';
import { AgentRepository } from '@arcaai/domains';
import { readAgentNoteOutput, type AgentNoteOutput, type AgentNoteSwitch } from '@arcaai/workflow-contract';
import type { NoteAgentRef } from './note-switches';

const INHERIT: AgentNoteOutput = Object.freeze({ factLedger: 'inherit', citations: 'inherit' });

/** OD-6 — per switch, any `off` wins, else any `on`, else `inherit`. */
function combine(switches: readonly AgentNoteSwitch[]): AgentNoteSwitch {
  if (switches.includes('off')) return 'off';
  return switches.includes('on') ? 'on' : 'inherit';
}

/**
 * TASK-1183 — the `parameters.note` switches of the governing workflow's agents, read for the
 * CONSULTATION's tenant (agents are tenant-owned content: never a SYSTEM read).
 *
 * OD-6 (2026-11-24): every `core.agent` of the workflow counts, and per switch any `off` wins, else
 * any `on`. OD-7: a ref without a number (`follow-active`) reads the active published version; a
 * pinned ref reads that version. An agent that is not found, belongs to another tenant, or cannot be
 * read counts as `inherit` (logged) — the other agents still decide.
 */
@Injectable()
export class NoteAgentOpinionService {
  private readonly logger = new Logger(NoteAgentOpinionService.name);

  constructor(
    @Inject(AgentRepository)
    private readonly agents: Pick<AgentRepository, 'findPublishedActiveBySlug' | 'findPublishedVisibleBySlugVersion'>,
  ) {}

  async read(tenantId: string, refs: readonly NoteAgentRef[]): Promise<AgentNoteOutput> {
    if (refs.length === 0) return INHERIT;
    const outputs = await Promise.all(refs.map((ref) => this.readOne(tenantId, ref)));
    return {
      factLedger: combine(outputs.map((output) => output.factLedger)),
      citations: combine(outputs.map((output) => output.citations)),
    };
  }

  private async readOne(tenantId: string, ref: NoteAgentRef): Promise<AgentNoteOutput> {
    try {
      const agent =
        ref.versionNumber === null
          ? await this.agents.findPublishedActiveBySlug(tenantId, ref.slug)
          : await this.agents.findPublishedVisibleBySlugVersion(tenantId, ref.slug, ref.versionNumber);
      if (!agent || agent.tenantId !== tenantId) return INHERIT;
      return readAgentNoteOutput(agent.parameters);
    } catch (error) {
      this.logger.warn({
        message: 'Note agent switches unreadable — this agent counts as inherit',
        agentSlug: ref.slug,
        error: error instanceof Error ? error.message : String(error),
      });
      return INHERIT;
    }
  }
}
