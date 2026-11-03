/**
 * TASK-1140 lane B — the ArcaAI UAT tenant's prompt templates, document templates and context schema.
 * Mock client, no live DB.
 */
import { describe, expect, it } from 'vitest';

import { SYSTEM_USER_ID } from '../00-constants';
import { definitionChecksum } from '../07e-consultation-note-context-schema';
import { compileShape, SEED_DOCUMENT_TEMPLATE_COMPILER_VERSION, shapeChecksum } from '../27-document-template-library';
import { seedArcaaiUatContent, seedArcaaiUatContextSchema } from '../30b-arcaai-uat-content';
import { ARCAAI_UAT_CONTEXT_SCHEMA, ARCAAI_UAT_DOCUMENT_TEMPLATES, ARCAAI_UAT_PROMPT_TEMPLATES } from '../30-arcaai-uat-content.generated';
import { ARCAAI_UAT_DEPARTMENTS, ARCAAI_UAT_TENANT } from '../30-arcaai-uat-tenant.generated';

type Row = Record<string, any>;

/** Minimal in-memory client: just the delegates and verbs these seeders use. */
const makeClient = (preset: { schemas?: Row[] } = {}) => {
  const tables: Record<string, Row[]> = {
    promptTemplate: [],
    promptVersion: [],
    documentTemplate: [],
    documentTemplateVersion: [],
    consultationContextSchema: [...(preset.schemas ?? [])],
    consultationContextSchemaVersion: [],
  };
  let writes = 0;
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
      if (v && typeof v === 'object' && 'not' in v) return row[k] !== v.not;
      return row[k] === v;
    });
  const delegate = (name: string) => ({
    findUnique: async ({ where }: Row) => tables[name]!.find((r) => matches(r, where)) ?? null,
    findFirst: async ({ where }: Row) => tables[name]!.find((r) => matches(r, where)) ?? null,
    create: async ({ data }: Row) => {
      writes += 1;
      tables[name]!.push({ ...data });
      return data;
    },
    upsert: async ({ where, update, create }: Row) => {
      const found = tables[name]!.find((r) => matches(r, where));
      if (found) {
        if (Object.keys(update).length > 0) writes += 1;
        Object.assign(found, update);
        return found;
      }
      writes += 1;
      tables[name]!.push({ ...create });
      return create;
    },
    updateMany: async ({ where, data }: Row) => {
      const hit = tables[name]!.filter((r) => matches(r, where));
      for (const r of hit) Object.assign(r, data);
      if (hit.length > 0) writes += 1;
      return { count: hit.length };
    },
  });
  const client = Object.fromEntries(Object.keys(tables).map((n) => [n, delegate(n)]));
  return { client: client as never, tables, writes: () => writes };
};

const UAT = ARCAAI_UAT_TENANT.id;
const deptIdByCode = new Map(ARCAAI_UAT_DEPARTMENTS.map((d) => [d.code, d.id]));

describe('UAT prompt templates', () => {
  it('seeds 33 APPROVED templates at v1 keeping ids and department ids', async () => {
    const { client, tables } = makeClient();
    await seedArcaaiUatContent(client);

    expect(tables.promptTemplate).toHaveLength(33);
    expect(tables.promptVersion).toHaveLength(33);
    for (const src of ARCAAI_UAT_PROMPT_TEMPLATES) {
      const row = tables.promptTemplate!.find((r) => r.id === src.id)!;
      expect(row, src.name).toBeDefined();
      expect(row).toMatchObject({
        tenantId: UAT,
        name: src.name,
        category: src.category,
        scope: src.scope,
        status: 'APPROVED',
        currentVersionNumber: 1,
        approvedVersionNumber: 1,
        departmentId: deptIdByCode.get(src.departmentCode),
        createdBy: SYSTEM_USER_ID,
      });
      const ver = tables.promptVersion!.find((r) => r.id === src.versionId)!;
      expect(ver).toMatchObject({ tenantId: UAT, promptTemplateId: src.id, versionNumber: 1, content: src.content, changedBy: SYSTEM_USER_ID });
    }
  });

  it('every department code resolves to a real department id', () => {
    const codes = [...ARCAAI_UAT_PROMPT_TEMPLATES.map((t) => t.departmentCode), ...ARCAAI_UAT_DOCUMENT_TEMPLATES.map((t) => t.departmentCode)];
    for (const code of codes) expect(deptIdByCode.get(code), code).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('every agent-bound prompt body is non-empty', () => {
    for (const t of ARCAAI_UAT_PROMPT_TEMPLATES.filter((x) => x.agentSlug)) expect(t.content.trim().length, t.name).toBeGreaterThan(0);
  });
});

describe('UAT document templates', () => {
  it('seeds 22 PUBLISHED templates pinned at v1, tenant-authored', async () => {
    const { client, tables } = makeClient();
    await seedArcaaiUatContent(client);

    expect(tables.documentTemplate).toHaveLength(22);
    expect(tables.documentTemplateVersion).toHaveLength(22);
    for (const src of ARCAAI_UAT_DOCUMENT_TEMPLATES) {
      expect(tables.documentTemplate!.find((r) => r.id === src.id), src.slug).toMatchObject({
        tenantId: UAT,
        slug: src.slug,
        status: 'PUBLISHED',
        pinnedVersionNumber: 1,
        sourceTemplateSlug: null,
        templateLocked: false,
        createdBy: SYSTEM_USER_ID,
      });
      expect(tables.documentTemplateVersion!.find((r) => r.id === src.versionId)).toMatchObject({
        tenantId: UAT,
        templateId: src.id,
        versionNumber: 1,
        shape: src.shape,
        compiled: src.compiled,
        compilerVersion: src.compilerVersion,
        checksum: src.checksum,
      });
    }
  });

  it('committed `compiled` equals what the current compiler gives for `shape`', () => {
    for (const t of ARCAAI_UAT_DOCUMENT_TEMPLATES) {
      expect(t.compiled, t.slug).toEqual(compileShape(t.shape as never));
      expect(t.compilerVersion).toBe(SEED_DOCUMENT_TEMPLATE_COMPILER_VERSION);
      expect(t.checksum, t.slug).toBe(shapeChecksum(t.shape));
    }
  });
});

describe('UAT context schema', () => {
  it('checksum matches the repo algorithm', () => {
    expect(ARCAAI_UAT_CONTEXT_SCHEMA.checksum).toBe(definitionChecksum(ARCAAI_UAT_CONTEXT_SCHEMA.definition));
  });

  it('writes the schema + version PUBLISHED, pinned at 1, as the tenant default', async () => {
    const { client, tables } = makeClient();
    await seedArcaaiUatContextSchema(client);
    expect(tables.consultationContextSchema![0]).toMatchObject({
      id: ARCAAI_UAT_CONTEXT_SCHEMA.id,
      tenantId: UAT,
      slug: ARCAAI_UAT_CONTEXT_SCHEMA.slug,
      status: 'PUBLISHED',
      pinnedVersionNumber: 1,
      isDefault: true,
      sourceTemplateSlug: null,
      templateLocked: false,
      createdBy: SYSTEM_USER_ID,
    });
    expect(tables.consultationContextSchemaVersion![0]).toMatchObject({
      id: ARCAAI_UAT_CONTEXT_SCHEMA.versionId,
      schemaId: ARCAAI_UAT_CONTEXT_SCHEMA.id,
      versionNumber: 1,
      checksum: ARCAAI_UAT_CONTEXT_SCHEMA.checksum,
      definition: ARCAAI_UAT_CONTEXT_SCHEMA.definition,
    });
  });

  it('demotes only the UAT tenant\'s phase-26 default clone', async () => {
    const uatClone = { id: 'clone-uat', tenantId: UAT, slug: 'consultation_note_context', isDefault: true };
    const otherClone = { id: 'clone-other', tenantId: 'other-tenant', slug: 'consultation_note_context', isDefault: true };
    const { client, tables } = makeClient({ schemas: [uatClone, otherClone] });
    await seedArcaaiUatContextSchema(client);
    expect(tables.consultationContextSchema!.find((r) => r.id === 'clone-uat')!.isDefault).toBe(false);
    expect(tables.consultationContextSchema!.find((r) => r.id === 'clone-other')!.isDefault).toBe(true);
    expect(tables.consultationContextSchema!.filter((r) => r.tenantId === UAT && r.isDefault)).toHaveLength(1);
  });
});

describe('re-seed', () => {
  it('the second run writes nothing', async () => {
    const { client, writes } = makeClient();
    await seedArcaaiUatContent(client);
    await seedArcaaiUatContextSchema(client);
    const after = writes();
    await seedArcaaiUatContent(client);
    await seedArcaaiUatContextSchema(client);
    expect(writes()).toBe(after);
  });

  it('does not revert an admin edit', async () => {
    const { client, tables } = makeClient();
    await seedArcaaiUatContent(client);
    const row = tables.promptTemplate![0]!;
    row.content = 'admin edit';
    row.status = 'DRAFT';
    await seedArcaaiUatContent(client);
    expect(row.content).toBe('admin edit');
    expect(row.status).toBe('DRAFT');
  });
});
