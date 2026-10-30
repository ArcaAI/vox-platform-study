/**
 * TASK-1102 (OD-7 a, OD-12, AC-16) — the seed side of the reference set.
 *
 *  1. phase 27 ships the SYSTEM TENANT-tier template bindings (`new-visit` / `revisit`);
 *  2. phase 26 copies them into a tenant CREATE-ONLY (a tenant row at the key is never touched, a
 *     re-seed adds nothing), only when the tenant holds a servable template of that slug, and never
 *     copies a DEPARTMENT or DOCTOR row;
 *  3. phase 26 copies EVERY live workflow row of a set with its `isDefault`, and never adds a second
 *     default (the live-row partial unique index would refuse it).
 *
 * The stand-in client enforces the two uniqueness rules the real database does, so a violation is a
 * test FAILURE, not an absorbed no-op.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { SYSTEM_TENANT_ID } from '../00-constants';
import { provisionTenantReferenceSet } from '../26-tenant-reference-set';
import {
  NEW_VISIT_NOTE_SLUG,
  REVISIT_NOTE_SLUG,
  SYSTEM_DOCUMENT_TEMPLATE_ASSIGNMENTS,
  seedDocumentTemplateLibrary,
} from '../27-document-template-library';

const TENANT = '50000000-0000-0000-0000-000000000000';

type Row = Record<string, unknown>;

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, expected]) => {
    if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
      const clause = expected as Row;
      if ('not' in clause) return row[key] !== clause['not'];
      throw new Error(`unsupported where operator on ${key}`);
    }
    return row[key] === expected;
  });
}

class Table {
  readonly rows: Row[] = [];
  constructor(
    private readonly name: string,
    private readonly rules: ((existing: Row[], data: Row) => string | null)[] = [],
  ) {}

  findMany({ where }: { where?: Row } = {}): Promise<Row[]> {
    return Promise.resolve(this.rows.filter((row) => matches(row, where)));
  }

  findFirst({ where }: { where?: Row } = {}): Promise<Row | null> {
    return Promise.resolve(this.rows.find((row) => matches(row, where)) ?? null);
  }

  findUnique({ where }: { where: Row }): Promise<Row | null> {
    return this.findFirst({ where });
  }

  create({ data }: { data: Row }): Promise<Row> {
    if (this.rows.some((row) => row['id'] === data['id'])) throw new Error(`${this.name}: duplicate primary key ${String(data['id'])}`);
    for (const rule of this.rules) {
      const violation = rule(this.rows, data);
      if (violation) throw new Error(`${this.name}: ${violation}`);
    }
    const row = { resourceStatus: 'ENABLED', ...data };
    this.rows.push(row);
    return Promise.resolve(row);
  }

  upsert({ where, create, update }: { where: Row; create: Row; update: Row }): Promise<Row> {
    const existing = this.rows.find((row) => matches(row, where));
    if (existing) {
      Object.assign(existing, update);
      return Promise.resolve(existing);
    }
    const row = { resourceStatus: 'ENABLED', ...create };
    this.rows.push(row);
    return Promise.resolve(row);
  }
}

/** Live-row uniqueness the migrations enforce, as predicates over the existing rows. */
const oneLiveBinding = (existing: Row[], data: Row) =>
  existing.some(
    (r) =>
      r['tenantId'] === data['tenantId'] &&
      r['scope'] === data['scope'] &&
      (r['scopeId'] ?? null) === (data['scopeId'] ?? null) &&
      (r['departmentId'] ?? null) === (data['departmentId'] ?? null) &&
      r['visitTypeKey'] === data['visitTypeKey'],
  )
    ? 'one live row per (tenant, scope, scopeId, departmentId, visitTypeKey)'
    : null;
const oneDefaultPerKey = (existing: Row[], data: Row) =>
  data['isDefault'] === true &&
  existing.some(
    (r) =>
      r['isDefault'] === true &&
      r['tenantId'] === data['tenantId'] &&
      r['scope'] === data['scope'] &&
      (r['scopeId'] ?? null) === (data['scopeId'] ?? null) &&
      r['paletteKey'] === data['paletteKey'] &&
      r['selectorKey'] === data['selectorKey'],
  )
    ? 'one default per (tenant, scope, scopeId, palette, selector)'
    : null;
const oneSlugPerKey = (existing: Row[], data: Row) =>
  existing.some(
    (r) =>
      r['tenantId'] === data['tenantId'] &&
      r['scope'] === data['scope'] &&
      (r['scopeId'] ?? null) === (data['scopeId'] ?? null) &&
      r['paletteKey'] === data['paletteKey'] &&
      r['selectorKey'] === data['selectorKey'] &&
      r['workflowDefinitionSlug'] === data['workflowDefinitionSlug'],
  )
    ? 'one live row per (…, workflowDefinitionSlug)'
    : null;

function makeClient() {
  return {
    consultationContextSchema: new Table('consultationContextSchema'),
    consultationContextSchemaVersion: new Table('consultationContextSchemaVersion'),
    promptTemplate: new Table('promptTemplate'),
    promptVersion: new Table('promptVersion'),
    agent: new Table('agent'),
    agentModelFallback: new Table('agentModelFallback'),
    agentAssignment: new Table('agentAssignment'),
    documentTemplate: new Table('documentTemplate'),
    documentTemplateVersion: new Table('documentTemplateVersion'),
    documentTemplateAssignment: new Table('documentTemplateAssignment', [oneLiveBinding]),
    workflowDefinition: new Table('workflowDefinition'),
    workflowAssignment: new Table('workflowAssignment', [oneDefaultPerKey, oneSlugPerKey]),
    workflowAssignmentChange: new Table('workflowAssignmentChange'),
  };
}
type FakeClient = ReturnType<typeof makeClient>;

/** The tenant's cloned template library (phase 26's documentTemplates kind has run). */
async function giveTenantTheTemplates(client: FakeClient, over: Row = {}): Promise<void> {
  for (const slug of [NEW_VISIT_NOTE_SLUG, REVISIT_NOTE_SLUG]) {
    await client.documentTemplate.create({
      data: { id: `tpl-${slug}`, tenantId: TENANT, slug, status: 'PUBLISHED', pinnedVersionNumber: 1, ...over },
    });
  }
}

describe('phase 27 — the SYSTEM TENANT-tier template bindings', () => {
  it('seeds new-visit -> consultation_note_new_visit and revisit -> consultation_note_revisit', async () => {
    const client = makeClient();
    // `seedSystemLibrary` upserts documentTemplate rows; the stand-in has the tables it needs.
    await seedDocumentTemplateLibrary(client as never);

    const rows = client.documentTemplateAssignment.rows;
    expect(rows.map((r) => [r['visitTypeKey'], r['documentTemplateSlug']]).sort()).toEqual([
      ['new-visit', 'consultation_note_new_visit'],
      ['revisit', 'consultation_note_revisit'],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ tenantId: SYSTEM_TENANT_ID, scope: 'TENANT', scopeId: null, departmentId: null });
    }
    expect(SYSTEM_DOCUMENT_TEMPLATE_ASSIGNMENTS).toHaveLength(2);
  });

  it('is idempotent (upsert by id)', async () => {
    const client = makeClient();
    await seedDocumentTemplateLibrary(client as never);
    await seedDocumentTemplateLibrary(client as never);
    expect(client.documentTemplateAssignment.rows).toHaveLength(2);
  });
});

describe('phase 26 — documentTemplateAssignments', () => {
  let client: FakeClient;

  beforeEach(async () => {
    client = makeClient();
    await seedDocumentTemplateLibrary(client as never);
    // The library seeded SYSTEM templates; the tenant gets its own cloned copies.
    client.documentTemplate.rows.length = 0;
    await giveTenantTheTemplates(client);
  });

  it('copies the SYSTEM bindings into the tenant and reports the count', async () => {
    const summary = await provisionTenantReferenceSet(client as never, TENANT);

    expect(summary.documentTemplateAssignments).toBe(2);
    const own = client.documentTemplateAssignment.rows.filter((r) => r['tenantId'] === TENANT);
    expect(own.map((r) => [r['visitTypeKey'], r['documentTemplateSlug']]).sort()).toEqual([
      ['new-visit', 'consultation_note_new_visit'],
      ['revisit', 'consultation_note_revisit'],
    ]);
    for (const row of own) expect(row).toMatchObject({ scope: 'TENANT', scopeId: null, departmentId: null });
  });

  it('is create-only and idempotent: a second run adds nothing', async () => {
    await provisionTenantReferenceSet(client as never, TENANT);
    const before = client.documentTemplateAssignment.rows.length;
    const second = await provisionTenantReferenceSet(client as never, TENANT);
    expect(second.documentTemplateAssignments).toBe(0);
    expect(client.documentTemplateAssignment.rows).toHaveLength(before);
  });

  it('never rewrites a tenant row at the key, whatever slug it points at', async () => {
    await client.documentTemplateAssignment.create({
      data: { id: 'own', tenantId: TENANT, scope: 'TENANT', scopeId: null, departmentId: null, visitTypeKey: 'new-visit', documentTemplateSlug: 'my-own' },
    });

    const summary = await provisionTenantReferenceSet(client as never, TENANT);

    expect(summary.documentTemplateAssignments).toBe(1);
    expect(client.documentTemplateAssignment.rows.find((r) => r['id'] === 'own')!['documentTemplateSlug']).toBe('my-own');
  });

  it('skips a binding whose template the tenant does not hold servable', async () => {
    client.documentTemplate.rows.find((r) => r['slug'] === REVISIT_NOTE_SLUG)!['status'] = 'DRAFT';

    const summary = await provisionTenantReferenceSet(client as never, TENANT);

    expect(summary.documentTemplateAssignments).toBe(1);
    expect(client.documentTemplateAssignment.rows.some((r) => r['tenantId'] === TENANT && r['visitTypeKey'] === 'revisit')).toBe(false);
  });

  it('never copies a DEPARTMENT or DOCTOR SYSTEM row', async () => {
    await client.documentTemplateAssignment.create({
      data: {
        id: 'sys-dept',
        tenantId: SYSTEM_TENANT_ID,
        scope: 'DEPARTMENT',
        scopeId: 'dept-of-system',
        departmentId: null,
        visitTypeKey: 'new-visit',
        documentTemplateSlug: NEW_VISIT_NOTE_SLUG,
      },
    });

    await provisionTenantReferenceSet(client as never, TENANT);

    expect(client.documentTemplateAssignment.rows.filter((r) => r['tenantId'] === TENANT && r['scope'] !== 'TENANT')).toEqual([]);
  });
});

describe('phase 26 — workflowAssignments copy every row of a set (TASK-1102 OD-12)', () => {
  let client: FakeClient;

  const publish = (slug: string) =>
    client.workflowDefinition.create({ data: { id: `wd-${slug}`, tenantId: TENANT, slug, status: 'PUBLISHED', isActive: true } });
  const systemRow = (id: string, slug: string, isDefault: boolean, selectorKey = '') =>
    client.workflowAssignment.create({
      data: { id, tenantId: SYSTEM_TENANT_ID, scope: 'TENANT', scopeId: null, paletteKey: 'core', workflowDefinitionSlug: slug, selectorKey, isDefault },
    });

  beforeEach(async () => {
    client = makeClient();
    await publish('gen-consultation');
    await publish('pre-op-assessment');
  });

  it('copies the default AND its siblings, with isDefault, plus a change row each', async () => {
    await systemRow('s1', 'pre-op-assessment', false); // listed first on purpose: the default must still win the slot
    await systemRow('s2', 'gen-consultation', true);

    const summary = await provisionTenantReferenceSet(client as never, TENANT);

    expect(summary.workflowAssignments).toBe(2);
    const own = client.workflowAssignment.rows.filter((r) => r['tenantId'] === TENANT);
    expect(Object.fromEntries(own.map((r) => [r['workflowDefinitionSlug'], r['isDefault']]))).toEqual({
      'gen-consultation': true,
      'pre-op-assessment': false,
    });
    expect(client.workflowAssignmentChange.rows.filter((r) => r['tenantId'] === TENANT)).toHaveLength(2);
  });

  it('is idempotent per (palette, selector, slug)', async () => {
    await systemRow('s1', 'gen-consultation', true);
    await provisionTenantReferenceSet(client as never, TENANT);
    const second = await provisionTenantReferenceSet(client as never, TENANT);
    expect(second.workflowAssignments).toBe(0);
    expect(client.workflowAssignment.rows.filter((r) => r['tenantId'] === TENANT)).toHaveLength(1);
  });

  it('leaves a key the tenant DECIDED alone (a row SYSTEM does not carry), so its default is never displaced', async () => {
    await systemRow('s1', 'gen-consultation', true);
    await client.workflowAssignment.create({
      data: {
        id: 'tenant-own',
        tenantId: TENANT,
        scope: 'TENANT',
        scopeId: null,
        paletteKey: 'core',
        workflowDefinitionSlug: 'pre-op-assessment',
        selectorKey: '',
        isDefault: true,
      },
    });

    const summary = await provisionTenantReferenceSet(client as never, TENANT);

    expect(summary.workflowAssignments).toBe(0);
    const own = client.workflowAssignment.rows.filter((r) => r['tenantId'] === TENANT);
    expect(own.map((r) => r['workflowDefinitionSlug'])).toEqual(['pre-op-assessment']);
  });

  it('fills in an incomplete set, and the missing sibling never becomes a second default', async () => {
    await systemRow('s1', 'gen-consultation', true);
    await systemRow('s2', 'pre-op-assessment', false);
    await client.workflowAssignment.create({
      data: {
        id: 'already',
        tenantId: TENANT,
        scope: 'TENANT',
        scopeId: null,
        paletteKey: 'core',
        workflowDefinitionSlug: 'gen-consultation',
        selectorKey: '',
        isDefault: true,
      },
    });

    const summary = await provisionTenantReferenceSet(client as never, TENANT);

    expect(summary.workflowAssignments).toBe(1);
    const own = client.workflowAssignment.rows.filter((r) => r['tenantId'] === TENANT);
    expect(Object.fromEntries(own.map((r) => [r['workflowDefinitionSlug'], r['isDefault']]))).toEqual({
      'gen-consultation': true,
      'pre-op-assessment': false,
    });
  });
});
