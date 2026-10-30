import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { OpenConsultationRequest } from '../../consultation/consultation/dto/open-consultation.request';
import { GenerateSummaryRequest } from '../../consultation/summary/dto/generate-summary.request';
import { PutMyDocumentTemplateAssignmentRequest } from '../dto/my-document-template-assignment.dto';

// TASK-1102 browser pass: a binding or an explicit choice REFERENCES an existing template, so the
// request validates it as a bounded string; existence and servability are the service's checks.
// Seeded tenants hold hyphenated slugs (ArcaAI: `arcaai-surg-soap-new-visit`) that the
// creation-time format would wrongly refuse.
const HYPHENATED = 'arcaai-surg-soap-new-visit';

function errorsOn<T extends object>(cls: new () => T, body: Record<string, unknown>, field: string): string[] {
  const instance = plainToInstance(cls, body);
  return validateSync(instance as object, { whitelist: true })
    .filter((e) => e.property === field)
    .flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('documentTemplateSlug is a reference, not a creation-format slug', () => {
  it('PUT users/me/document-template-assignments accepts an existing hyphenated slug', () => {
    expect(errorsOn(PutMyDocumentTemplateAssignmentRequest, { documentTemplateSlug: HYPHENATED }, 'documentTemplateSlug')).toEqual([]);
  });

  it('summary/async accepts it', () => {
    expect(errorsOn(GenerateSummaryRequest, { documentTemplateSlug: HYPHENATED }, 'documentTemplateSlug')).toEqual([]);
  });

  it('open accepts it', () => {
    expect(errorsOn(OpenConsultationRequest, { documentTemplateSlug: HYPHENATED }, 'documentTemplateSlug')).toEqual([]);
  });

  it('still bounds the length and refuses an empty string', () => {
    expect(errorsOn(PutMyDocumentTemplateAssignmentRequest, { documentTemplateSlug: 'x'.repeat(129) }, 'documentTemplateSlug')).not.toEqual([]);
    expect(errorsOn(PutMyDocumentTemplateAssignmentRequest, { documentTemplateSlug: '' }, 'documentTemplateSlug')).not.toEqual([]);
  });
});
