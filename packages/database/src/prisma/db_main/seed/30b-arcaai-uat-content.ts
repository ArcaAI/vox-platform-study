/**
 * TASK-1140 — the ArcaAI UAT tenant's context schema, prompt templates and document templates.
 *
 * Data comes from the frozen snapshot `30-arcaai-uat-content.generated.ts`. Every write is
 * CREATE-ONLY (empty `update`, or skip when present), so a re-seed never reverts an admin edit.
 *
 * - `seedArcaaiUatContent` runs after phase 29, before phase 26 (the reference-set clone).
 * - `seedArcaaiUatContextSchema` runs after phase 26 and after `seedArcaiTwoContextSchemas`: it demotes
 *   whichever clone phase 26 made this tenant's default (THIS tenant only), then installs the UAT schema.
 */
import type { CorePrismaClient } from '../../../client';
import { SYSTEM_USER_ID } from './00-constants';
import { SEED_DOCUMENT_TEMPLATE_COMPILER_VERSION } from './27-document-template-library';
import { ARCAAI_UAT_CONTEXT_SCHEMA, ARCAAI_UAT_DOCUMENT_TEMPLATES, ARCAAI_UAT_PROMPT_TEMPLATES } from './30-arcaai-uat-content.generated';
import { ARCAAI_UAT_DEPARTMENTS, ARCAAI_UAT_TENANT } from './30-arcaai-uat-tenant.generated';

const TENANT_ID = ARCAAI_UAT_TENANT.id;
const DEPARTMENT_ID_BY_CODE = new Map<string, string>(ARCAAI_UAT_DEPARTMENTS.map((d) => [d.code, d.id]));

const departmentIdFor = (code: string): string => {
  const id = DEPARTMENT_ID_BY_CODE.get(code);
  if (!id) throw new Error(`ArcaAI UAT seed: unknown department code ${code}`);
  return id;
};

export const seedArcaaiUatContent = async (client: CorePrismaClient): Promise<void> => {
  console.log('Seeding the ArcaAI UAT prompt and document templates (TASK-1140)...');

  for (const t of ARCAAI_UAT_PROMPT_TEMPLATES) {
    const head = {
      id: t.id,
      tenantId: TENANT_ID,
      name: t.name,
      description: t.description,
      content: t.content,
      category: t.category as never,
      status: 'APPROVED' as const,
      scope: t.scope as never,
      variables: t.variables as never,
      currentVersionNumber: 1,
      approvedVersionNumber: 1,
      departmentId: departmentIdFor(t.departmentCode),
      tags: [...t.tags],
      createdBy: SYSTEM_USER_ID,
    };
    await client.promptTemplate.upsert({ where: { id: t.id }, update: {}, create: head });

    const existing = await client.promptVersion.findUnique({ where: { id: t.versionId }, select: { id: true } });
    if (!existing) {
      await client.promptVersion.create({
        data: {
          id: t.versionId,
          tenantId: TENANT_ID,
          promptTemplateId: t.id,
          versionNumber: 1,
          content: t.content,
          variables: t.variables as never,
          changeReason: t.changeReason,
          changedBy: SYSTEM_USER_ID,
        },
      });
    }
  }

  for (const d of ARCAAI_UAT_DOCUMENT_TEMPLATES) {
    const head = {
      id: d.id,
      tenantId: TENANT_ID,
      slug: d.slug,
      name: d.name,
      description: d.description,
      status: 'PUBLISHED' as const,
      pinnedVersionNumber: 1,
      isDefault: d.isDefault,
      sourceTemplateSlug: null,
      templateLocked: false,
      createdBy: SYSTEM_USER_ID,
    };
    await client.documentTemplate.upsert({ where: { id: d.id }, update: {}, create: head });

    // The version row is immutable (a DB trigger rejects UPDATE): written once, never touched.
    const existing = await client.documentTemplateVersion.findUnique({ where: { id: d.versionId }, select: { id: true } });
    if (!existing) {
      await client.documentTemplateVersion.create({
        data: {
          id: d.versionId,
          tenantId: TENANT_ID,
          templateId: d.id,
          versionNumber: 1,
          shape: d.shape as never,
          compiled: d.compiled as never,
          compilerVersion: d.compilerVersion ?? SEED_DOCUMENT_TEMPLATE_COMPILER_VERSION,
          checksum: d.checksum,
          changeReason: d.changeReason,
          createdBy: SYSTEM_USER_ID,
        },
      });
    }
  }

  console.log(`  ✓ ArcaAI UAT: ${ARCAAI_UAT_PROMPT_TEMPLATES.length} prompt templates, ${ARCAAI_UAT_DOCUMENT_TEMPLATES.length} document templates`);
};

export const seedArcaaiUatContextSchema = async (client: CorePrismaClient): Promise<void> => {
  const s = ARCAAI_UAT_CONTEXT_SCHEMA;
  const existing = await client.consultationContextSchema.findFirst({
    where: { tenantId: TENANT_ID, OR: [{ id: s.id }, { slug: s.slug }] },
    select: { id: true },
  });
  if (existing) {
    console.log('  ✓ ArcaAI UAT context schema already present');
    return;
  }

  // Demote the phase-26 clone first so the tenant is never left with two defaults. THIS tenant only.
  if (s.isDefault) {
    await client.consultationContextSchema.updateMany({
      where: { tenantId: TENANT_ID, isDefault: true },
      data: { isDefault: false, updatedBy: SYSTEM_USER_ID },
    });
  }

  await client.consultationContextSchema.create({
    data: {
      id: s.id,
      tenantId: TENANT_ID,
      slug: s.slug,
      name: s.name,
      description: s.description,
      scope: s.scope as never,
      departmentId: null,
      status: 'PUBLISHED',
      pinnedVersionNumber: 1,
      isDefault: s.isDefault,
      sourceTemplateSlug: null,
      templateLocked: false,
      resourceStatus: 'ENABLED',
      createdBy: SYSTEM_USER_ID,
    },
  });
  await client.consultationContextSchemaVersion.create({
    data: {
      id: s.versionId,
      tenantId: TENANT_ID,
      schemaId: s.id,
      versionNumber: 1,
      definition: s.definition as never,
      checksum: s.checksum,
      changeReason: s.changeReason,
      createdBy: SYSTEM_USER_ID,
    },
  });
  console.log('  ✓ ArcaAI UAT context schema created and made the tenant default');
};
