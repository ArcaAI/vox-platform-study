import { Inject, Injectable } from '@nestjs/common';
import { AgentRepository } from '@arcaai/domains';
import { readAgentNoteOutput, type AgentNoteOutput } from '@arcaai/workflow-contract';
import type { NoteAgentRef } from './note-switches';

const INHERIT: AgentNoteOutput = Object.freeze({ factLedger: 'inherit', citations: 'inherit' });

/**
 * TASK-1183 — the note-writing agent's `parameters.note` switches, read for the CONSULTATION's
 * tenant (agents are tenant-owned content: never a SYSTEM read). A pinned / frozen version is read
 * as that version; no version ⇒ the active published one. An agent that is not found answers
 * `inherit`; a failed read throws — the policies decide what a failure means.
 */
@Injectable()
export class NoteAgentOpinionService {
  constructor(
    @Inject(AgentRepository)
    private readonly agents: Pick<AgentRepository, 'findPublishedActiveBySlug' | 'findPublishedVisibleBySlugVersion'>,
  ) {}

  async read(tenantId: string, ref: NoteAgentRef): Promise<AgentNoteOutput> {
    const agent =
      ref.versionNumber === null
        ? await this.agents.findPublishedActiveBySlug(tenantId, ref.slug)
        : await this.agents.findPublishedVisibleBySlugVersion(tenantId, ref.slug, ref.versionNumber);
    if (!agent || agent.tenantId !== tenantId) return INHERIT;
    return readAgentNoteOutput(agent.parameters);
  }
}
