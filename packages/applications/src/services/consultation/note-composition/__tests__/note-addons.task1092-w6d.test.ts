/**
 * TASK-1092 w6d — "Today's Recorded Facts" is an ADD-ON of the case note, not a section of the
 * Document template. A tenant admin switches it per workflow in `graph.settings.noteAddons`
 * (`{ recordedFacts?: boolean }`); absent = enabled, so every workflow keeps today's note.
 *
 * Resolution is the consultation's governing workflow — the same workflow the note template is
 * derived from (governing run → recorded selection → the department's assignment with the visit
 * type), read off its PUBLISHED version. A lookup that fails keeps the add-on on (today's note).
 */
import { describe, expect, it, vi } from 'vitest';

import { ExpectedNoteTemplateService, conformNoteForConsultation } from '../expected-note-template.service';
import { noteAddonsOf } from '../note-addons';
import { TENANT_WORKFLOW_GOVERNS_MARKER } from '../../governing-engine';

const TENANT = 'tenant-w6d';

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
  const templates = { resolveForGeneration: vi.fn() };
  const service = new ExpectedNoteTemplateService(definitions as never, assignments as never, templates as never);
  return { service, definitions, assignments };
}

const consultation = (overrides: Record<string, unknown> = {}) =>
  ({ id: 'c-1', tenantId: TENANT, departmentId: 'dept-1', parentConsultationId: null, metadata: null, ...overrides }) as never;

describe('noteAddonsOf — the add-ons a workflow definition carries', () => {
  it('absent settings, absent noteAddons, absent key → the add-on is ON', () => {
    expect(noteAddonsOf(null)).toEqual({ recordedFacts: true });
    expect(noteAddonsOf({ graph: graph() })).toEqual({ recordedFacts: true });
    expect(noteAddonsOf({ graph: graph({ connections: ['api'], sources: ['consultation'] }) })).toEqual({ recordedFacts: true });
    expect(noteAddonsOf({ graph: graph({ connections: [], sources: [], noteAddons: {} }) })).toEqual({ recordedFacts: true });
  });

  it('only an explicit false turns it off; anything else keeps it on', () => {
    expect(noteAddonsOf({ graph: graph({ connections: [], sources: [], noteAddons: { recordedFacts: false } }) })).toEqual({ recordedFacts: false });
    expect(noteAddonsOf({ graph: graph({ connections: [], sources: [], noteAddons: { recordedFacts: true } }) })).toEqual({ recordedFacts: true });
    expect(noteAddonsOf({ graph: graph({ connections: [], sources: [], noteAddons: { recordedFacts: 'no' } }) })).toEqual({ recordedFacts: true });
  });
});

describe('ExpectedNoteTemplateService.noteAddonsForConsultation', () => {
  it("reads the department workflow's published settings (no governing run yet)", async () => {
    const { service, definitions, assignments } = build({
      definitions: { 'dept-workflow': { graph: graph({ connections: ['api'], sources: ['consultation'], noteAddons: { recordedFacts: false } }) } },
    });
    await expect(service.noteAddonsForConsultation(consultation())).resolves.toEqual({ recordedFacts: false });
    expect(assignments.resolve).toHaveBeenCalledWith(TENANT, expect.any(String), 'dept-1', ['visit-type:new-visit']);
    expect(definitions.findPublishedBySlug).toHaveBeenCalledWith(TENANT, 'dept-workflow');
  });

  it("the governing run's workflow wins over the department assignment", async () => {
    const { service, assignments } = build({
      definitions: {
        governed: { graph: graph({ connections: [], sources: ['consultation'], noteAddons: { recordedFacts: false } }) },
        'dept-workflow': { graph: graph() },
      },
    });
    const governed = consultation({
      metadata: { governingEngine: { engine: TENANT_WORKFLOW_GOVERNS_MARKER, workflowRunId: 'run-1', workflowDefinitionSlug: 'governed' } },
    });
    await expect(service.noteAddonsForConsultation(governed)).resolves.toEqual({ recordedFacts: false });
    expect(assignments.resolve).not.toHaveBeenCalled();
  });

  it('a workflow that never set the add-on keeps it on', async () => {
    const { service } = build({ definitions: { 'dept-workflow': { graph: graph({ connections: ['api'], sources: ['consultation'] }) } } });
    await expect(service.noteAddonsForConsultation(consultation())).resolves.toEqual({ recordedFacts: true });
  });

  it('no workflow, an unpublished slug, or a failed lookup → on (the note as today)', async () => {
    await expect(build({ assignmentSlug: null }).service.noteAddonsForConsultation(consultation())).resolves.toEqual({ recordedFacts: true });
    await expect(build({ definitions: {} }).service.noteAddonsForConsultation(consultation())).resolves.toEqual({ recordedFacts: true });
    await expect(build({ definitionsThrow: true }).service.noteAddonsForConsultation(consultation())).resolves.toEqual({ recordedFacts: true });
  });
});

describe('conformNoteForConsultation — every note write honours the add-on', () => {
  const NOTE = '## Assessment\nStable angina.\n\n## Plan\nECG.';
  const BLOCK =
    "## Today's Recorded Facts\nFrom this visit's transcript, compiled by code (not the AI) — verify before signing.\nVitals: BP 152/94 mmHg";

  it('add-on OFF: a recorded-facts block in the note (an older version, a model copy) is not kept', async () => {
    const resolver = { forConsultation: vi.fn(async () => null), noteAddonsForConsultation: vi.fn(async () => ({ recordedFacts: false })) };
    const result = await conformNoteForConsultation(resolver, consultation(), `${NOTE}\n\n${BLOCK}`);
    expect(result.content).toBe(NOTE);
    expect(result.recordedFacts).toBe(false);
  });

  it('add-on OFF with a template: the template sections are conformed and the block is not kept', async () => {
    const resolver = {
      forConsultation: vi.fn(async () => ({
        slug: 't',
        templateId: 't',
        visitType: 'new-visit',
        workflowDefinitionSlug: 'w',
        sections: [
          { key: 'assessment', title: 'Assessment' },
          { key: 'plan', title: 'Plan' },
        ],
      })),
      noteAddonsForConsultation: vi.fn(async () => ({ recordedFacts: false })),
    };
    const result = await conformNoteForConsultation(resolver, consultation(), `${NOTE}\n\n${BLOCK}`);
    expect(result.content).toBe(NOTE);
  });

  it('add-on ON (or a resolver that cannot say): the block is kept verbatim', async () => {
    const on = { forConsultation: vi.fn(async () => null), noteAddonsForConsultation: vi.fn(async () => ({ recordedFacts: true })) };
    expect((await conformNoteForConsultation(on, consultation(), `${NOTE}\n\n${BLOCK}`)).content).toBe(`${NOTE}\n\n${BLOCK}`);

    const legacy = { forConsultation: vi.fn(async () => null) };
    const kept = await conformNoteForConsultation(legacy, consultation(), `${NOTE}\n\n${BLOCK}`);
    expect(kept.content).toBe(`${NOTE}\n\n${BLOCK}`);
    expect(kept.recordedFacts).toBe(true);

    const failing = { forConsultation: vi.fn(async () => null), noteAddonsForConsultation: vi.fn(async () => Promise.reject(new Error('x'))) };
    expect((await conformNoteForConsultation(failing, consultation(), `${NOTE}\n\n${BLOCK}`)).recordedFacts).toBe(true);
  });

  it('no resolver at all → on', async () => {
    expect((await conformNoteForConsultation(undefined, consultation(), NOTE)).recordedFacts).toBe(true);
  });
});
