/**
 * TASK-1102 AC-7 — `documentTemplateSlug` on open and on `summary/async`: a string SETS, `null`
 * CLEARS, absent LEAVES; anything that could never name a template is refused at the edge.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { getMetadataStorage } from 'class-validator';
/** `@nestjs/swagger`'s property-metadata key (`API_MODEL_PROPERTIES`). */
const API_MODEL_PROPERTIES = 'swagger/apiModelProperties';
import { OpenConsultationRequest } from '../../consultation/consultation/dto/open-consultation.request';
import { GenerateSummaryRequest } from '../../consultation/summary/dto/generate-summary.request';

const whitelist = { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true };

describe.each([
  ['OpenConsultationRequest', OpenConsultationRequest, { patientId: 'p-1' }],
  ['GenerateSummaryRequest', GenerateSummaryRequest, {}],
] as const)('%s.documentTemplateSlug', (_name, Dto, base) => {
  const errorsFor = (body: Record<string, unknown>) =>
    validateSync(plainToInstance(Dto as never, { ...base, ...body }) as object, whitelist).filter((e) => e.property === 'documentTemplateSlug');

  it('accepts a slug, null and absence, and keeps null distinct from absent', () => {
    expect(errorsFor({ documentTemplateSlug: 'surg_soap' })).toEqual([]);
    expect(errorsFor({ documentTemplateSlug: null })).toEqual([]);
    expect(errorsFor({})).toEqual([]);
    expect(
      (plainToInstance(Dto as never, { ...base, documentTemplateSlug: null }) as { documentTemplateSlug?: unknown }).documentTemplateSlug,
    ).toBeNull();
    expect('documentTemplateSlug' in (plainToInstance(Dto as never, { ...base }) as object)).toBe(false);
  });

  // A slug is a REFERENCE (browser pass, 2026-10-30): any non-empty bounded string passes the DTO, and the
  // service decides whether it names a selectable template. Seeded tenants hold hyphenated slugs.
  it('refuses a value that is not a non-empty bounded string', () => {
    for (const bad of [42, '', 'x'.repeat(129)]) expect(errorsFor({ documentTemplateSlug: bad }).length).toBeGreaterThan(0);
  });

  it('accepts an existing hyphenated slug (the service checks selectability)', () => {
    expect(errorsFor({ documentTemplateSlug: 'arcaai-surg-soap-new-visit' })).toEqual([]);
  });

  it('is declared on the class (forbidNonWhitelisted would otherwise reject the body)', () => {
    const declared = getMetadataStorage()
      .getTargetValidationMetadatas(Dto as never, '', true, false)
      .map((m) => m.propertyName);
    expect(declared).toContain('documentTemplateSlug');
  });
});

describe('GenerateSummaryRequest deprecations', () => {
  it('marks the legacy `template` (and the ignored `dnaStyleId`) deprecated in OpenAPI', () => {
    const meta = (key: string) => Reflect.getMetadata(API_MODEL_PROPERTIES, GenerateSummaryRequest.prototype, key) as { deprecated?: boolean };
    expect(meta('template').deprecated).toBe(true);
    expect(meta('dnaStyleId').deprecated).toBe(true);
  });
});
