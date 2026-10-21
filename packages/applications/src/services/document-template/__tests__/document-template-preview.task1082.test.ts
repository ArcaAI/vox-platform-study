/**
 * TASK-1082 — the document-template PREVIEW: a pure, deterministic projection of a shape.
 * No model, no write — structure is frozen.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { DocumentTemplateService } from '../document-template.service';
import { buildDocumentTemplatePreview } from '../document-template-preview';
import { compileDocumentTemplate } from '../document-template-compiler';

const SHAPE = {
  schemaVersion: '1.0',
  title: 'Discharge Summary',
  sections: [
    { key: 'admission_reason', title: 'Reason for Admission', form: 'PROSE', required: true },
    { key: 'procedures', title: 'Procedures', form: 'BULLETS' },
    {
      key: 'vitals',
      title: 'Vitals',
      form: 'STRUCTURED',
      fields: {
        type: 'object',
        required: ['pulse'],
        properties: {
          pulse: { type: 'integer', description: 'Beats per minute' },
          rhythm: { type: 'string', enum: ['regular', 'irregular'] },
          stable: { type: 'boolean' },
          readings: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'number' } } } },
        },
      },
    },
  ],
} as never;

describe('buildDocumentTemplatePreview', () => {
  it('outlines sections in authored order with required markers and flattened field paths', () => {
    const { sections } = buildDocumentTemplatePreview(SHAPE);
    expect(sections.map((s) => [s.key, s.title, s.required])).toEqual([
      ['admission_reason', 'Reason for Admission', true],
      ['procedures', 'Procedures', false],
      ['vitals', 'Vitals', false],
    ]);
    expect(sections[0].fields).toEqual([{ path: 'admission_reason', type: 'string', required: true }]);
    const vitals = sections[2].fields;
    expect(vitals).toContainEqual({ path: 'vitals.pulse', type: 'integer', required: true, description: 'Beats per minute' });
    expect(vitals).toContainEqual({ path: 'vitals.rhythm', type: 'string', required: false });
    expect(vitals).toContainEqual({ path: 'vitals.readings[].value', type: 'number', required: false });
  });

  it('builds a placeholder example: <string>, 0, false, first enum value — never null, deterministic', () => {
    const { example } = buildDocumentTemplatePreview(SHAPE);
    expect(example).toEqual({
      admission_reason: '<string>',
      procedures: '- <string>\n- <string>',
      vitals: { pulse: 0, rhythm: 'regular', stable: false, readings: [{ label: '<string>', value: 0 }] },
    });
    expect(buildDocumentTemplatePreview(SHAPE).example).toEqual(example);
  });

  it('returns the compiled json_schema of the same shape (the publish compiler, dry-run)', () => {
    const { compiledSchema } = buildDocumentTemplatePreview(SHAPE);
    expect(compiledSchema).toEqual(compileDocumentTemplate(SHAPE).responseFormat.json_schema);
  });
});

describe('DocumentTemplateService.preview', () => {
  const cls = { get: vi.fn() };
  const templates = { findById: vi.fn(), create: vi.fn(), update: vi.fn(), updateWithVersion: vi.fn() };
  const versions = { findByTemplateAndVersionNumber: vi.fn(), findLatestForTemplate: vi.fn(), create: vi.fn() };
  let service: DocumentTemplateService;

  beforeEach(() => {
    vi.clearAllMocks();
    cls.get.mockImplementation((key: string) => (key === 'tenantId' ? 'tenant-1' : undefined));
    service = new DocumentTemplateService(templates as never, versions as never, { emit: vi.fn() } as never, cls as never);
    templates.findById.mockResolvedValue({ id: 't1', tenantId: 'tenant-1', pinnedVersionNumber: 2 });
    versions.findByTemplateAndVersionNumber.mockImplementation(async (_id: string, n: number) => ({ versionNumber: n, shape: SHAPE }));
  });

  it('defaults to the PINNED version and writes nothing', async () => {
    const out = await service.preview('t1', {});
    expect(versions.findByTemplateAndVersionNumber).toHaveBeenCalledWith('t1', 2);
    expect(out.versionNumber).toBe(2);
    expect(out.sections).toHaveLength(3);
    expect(versions.create).not.toHaveBeenCalled();
    expect(templates.update).not.toHaveBeenCalled();
    expect(templates.updateWithVersion).not.toHaveBeenCalled();
  });

  it('honours an explicit versionNumber', async () => {
    expect((await service.preview('t1', { versionNumber: 1 })).versionNumber).toBe(1);
  });

  it('falls back to the latest version when nothing is pinned', async () => {
    templates.findById.mockResolvedValue({ id: 't1', tenantId: 'tenant-1', pinnedVersionNumber: null });
    versions.findLatestForTemplate.mockResolvedValue({ versionNumber: 5, shape: SHAPE });
    expect((await service.preview('t1', {})).versionNumber).toBe(5);
  });

  it('404s a cross-tenant template, an unknown version, and a template with no versions', async () => {
    templates.findById.mockResolvedValue({ id: 't1', tenantId: 'other', pinnedVersionNumber: 1 });
    await expect(service.preview('t1', {})).rejects.toBeInstanceOf(NotFoundException);
    templates.findById.mockResolvedValue({ id: 't1', tenantId: 'tenant-1', pinnedVersionNumber: 1 });
    versions.findByTemplateAndVersionNumber.mockResolvedValue(null);
    await expect(service.preview('t1', { versionNumber: 9 })).rejects.toBeInstanceOf(NotFoundException);
    templates.findById.mockResolvedValue({ id: 't1', tenantId: 'tenant-1', pinnedVersionNumber: null });
    versions.findLatestForTemplate.mockResolvedValue(null);
    await expect(service.preview('t1', {})).rejects.toBeInstanceOf(NotFoundException);
  });
});
