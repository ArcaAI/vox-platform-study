/**
 * TASK-1102 L-RES test fixture — a REAL `DocumentTemplateService` over an in-memory catalog, so
 * every servability decision in the resolver tests is the production one (`resolveForGeneration`
 * and its `isServable` check), never a re-implementation in a mock.
 */
import { vi } from 'vitest';
import { DocumentTemplateAssignmentEntity, DocumentTemplateStatus, PipelinePolicyScope, ResourceStatusType } from '@arcaai/domains';

import { DocumentTemplateService } from '../../../document-template.service';
import { compileDocumentTemplate } from '../../../document-template-compiler';

export const TENANT = '50000000-0000-0000-0000-000000001102';

export interface CatalogTemplate {
  slug: string;
  status?: DocumentTemplateStatus;
  pinnedVersionNumber?: number | null;
  isDefault?: boolean;
}

/** A shape whose title and single section are named after the slug, so a result is self-describing. */
export function shapeFor(slug: string) {
  return {
    schemaVersion: '1.0',
    title: `Title ${slug}`,
    sections: [{ key: 'body', title: `Body of ${slug}`, form: 'PROSE' as const }],
  };
}

export function catalogService(templates: CatalogTemplate[]) {
  const rows = templates.map((t, index) => ({
    id: `tpl-${t.slug}`,
    tenantId: TENANT,
    slug: t.slug,
    name: `Name ${t.slug}`,
    status: t.status ?? DocumentTemplateStatus.PUBLISHED,
    pinnedVersionNumber: t.pinnedVersionNumber === undefined ? 1 : t.pinnedVersionNumber,
    isDefault: t.isDefault ?? false,
    order: index,
  }));
  const templateRepository = {
    findByTenantAndSlug: vi.fn(async (tenantId: string, slug: string) => rows.find((r) => r.tenantId === tenantId && r.slug === slug) ?? null),
    findDefaultForTenant: vi.fn(async (tenantId: string) => rows.find((r) => r.tenantId === tenantId && r.isDefault) ?? null),
  };
  const versionRepository = {
    findByTemplateAndVersionNumber: vi.fn(async (templateId: string, versionNumber: number) => {
      const row = rows.find((r) => r.id === templateId);
      if (!row) return null;
      return { id: `ver-${row.slug}-${versionNumber}`, versionNumber, compiled: compileDocumentTemplate(shapeFor(row.slug) as never) };
    }),
  };
  const service = new DocumentTemplateService(
    templateRepository as never,
    versionRepository as never,
    { emit: vi.fn() } as never,
    { get: vi.fn(), set: vi.fn() } as never,
  );
  return { service, templateRepository, versionRepository };
}

let rowSeq = 0;
export function row(
  scope: PipelinePolicyScope,
  scopeId: string | null,
  visitTypeKey: string,
  documentTemplateSlug: string,
  departmentId: string | null = null,
): DocumentTemplateAssignmentEntity {
  rowSeq += 1;
  return new DocumentTemplateAssignmentEntity({
    id: `row-${rowSeq}`,
    tenantId: TENANT,
    scope,
    scopeId,
    departmentId,
    visitTypeKey,
    documentTemplateSlug,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-30T00:00:00Z'),
    updatedAt: new Date('2026-10-30T00:00:00Z'),
    version: 1,
  } as never);
}

export function assignmentsOf(rows: DocumentTemplateAssignmentEntity[] | (() => Promise<DocumentTemplateAssignmentEntity[]>)) {
  return { findCandidates: vi.fn(typeof rows === 'function' ? rows : async () => rows) };
}
