/**
 * TASK-1177 AC-4/AC-5/AC-9 — the governing workflow's fact-ledger opinion
 * (`graph.settings.factLedger`), read off the SAME published workflow the note template and the
 * add-ons come from. The department's assigned workflow is how a department differs from its tenant.
 */
import { describe, expect, it, vi } from 'vitest';

import { ExpectedNoteTemplateService } from '../expected-note-template.service';

const TENANT = 'tenant-1177';

const graph = (settings?: Record<string, unknown>) => ({ version: 1, nodes: [], edges: [], ...(settings ? { settings } : {}) });

function build(options: { definitions?: Record<string, unknown>; assignmentSlug?: string | null; definitionsThrow?: boolean } = {}) {
  const definitions = {
    findPublishedBySlug: vi.fn(async (_tenant: string, slug: string) => {
      if (options.definitionsThrow) throw new Error('db down');
      return (options.definitions ?? {})[slug] ?? null;
    }),
  };
  const assignments = {
    resolve: vi.fn(async () => ({
      workflowDefinitionSlug: options.assignmentSlug === undefined ? 'dept-workflow' : options.assignmentSlug,
      source: 'department',
      selector: [],
    })),
  };
  const service = new ExpectedNoteTemplateService(definitions as never, assignments as never, { resolveForGeneration: vi.fn() } as never);
  return { service, assignments };
}

const consultation = { id: 'c-1', tenantId: TENANT, departmentId: 'dept-1', parentConsultationId: null, metadata: null };

describe('ExpectedNoteTemplateService.factLedgerForConsultation', () => {
  it("reads the department's assigned workflow's opinion and names it", async () => {
    const { service, assignments } = build({
      definitions: { 'dept-workflow': { graph: graph({ connections: [], sources: [], factLedger: { mode: 'off', extractorAgentSlug: 'long-ledger' } }) } },
    });
    await expect(service.factLedgerForConsultation(consultation)).resolves.toEqual({
      opinion: { mode: 'off', extractorAgentSlug: 'long-ledger' },
      workflowDefinitionSlug: 'dept-workflow',
      // TASK-1183 — the reader also names the note-writing agent; this graph has none compiled.
      noteAgent: null,
    });
    expect(assignments.resolve).toHaveBeenCalledWith(TENANT, expect.any(String), 'dept-1', expect.any(Array));
  });

  it('no assigned workflow, an unpublished slug or no block ⇒ inherit', async () => {
    const inherit = { opinion: { mode: 'inherit', extractorAgentSlug: null }, workflowDefinitionSlug: null, noteAgent: null };
    await expect(build({ assignmentSlug: null }).service.factLedgerForConsultation(consultation)).resolves.toEqual(inherit);
    await expect(build({ definitions: {} }).service.factLedgerForConsultation(consultation)).resolves.toEqual(inherit);
    await expect(
      build({ definitions: { 'dept-workflow': { graph: graph() } } }).service.factLedgerForConsultation(consultation),
    ).resolves.toEqual({ opinion: { mode: 'inherit', extractorAgentSlug: null }, workflowDefinitionSlug: 'dept-workflow', noteAgent: null });
  });

  it('a failed lookup throws (the policy service decides what that means)', async () => {
    await expect(build({ definitionsThrow: true }).service.factLedgerForConsultation(consultation)).rejects.toThrow('db down');
  });
});
