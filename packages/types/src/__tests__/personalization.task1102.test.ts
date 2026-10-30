import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  PERSONALIZATION_ERROR_CODES,
  isPersonalizationErrorCode,
  type ResolvedConsultationTemplateView,
  type TierResolvedFrom,
  type TierResolvedVia,
  type WritingStyleProvenance,
} from '../personalization.js';

const backend = readFileSync(
  path.resolve(__dirname, '../../../applications/src/services/personalization/contracts/personalization.contract.ts'),
  'utf8',
);

describe('personalization vocabulary (TASK-1102)', () => {
  it('carries every code of the backend PersonalizationErrorCode contract', () => {
    const block = backend.slice(backend.indexOf('PersonalizationErrorCode = {'), backend.indexOf('} as const'));
    const backendCodes = [...block.matchAll(/^\s+([A-Z_]+):\s*'/gm)].map((m) => m[1]);
    expect(backendCodes.length).toBeGreaterThanOrEqual(8);
    for (const code of backendCodes) expect(PERSONALIZATION_ERROR_CODES).toContain(code);
  });

  it('carries the sibling 400/409 codes the personalization routes raise', () => {
    for (const code of [
      'WORKFLOW_ASSIGNMENT_DUPLICATE',
      'WORKFLOW_DEFAULT_IN_USE',
      'DOCUMENT_TEMPLATE_ASSIGNMENT_EXISTS',
      'VISIT_TYPE_INVALID',
      'ASSIGNMENT_KEY_INVALID',
      'CLINICIAN_REQUIRED',
      'TEMPLATE_CHOICE_NOT_ALLOWED',
      'CONSULTATION_APPROVED',
    ]) {
      expect(isPersonalizationErrorCode(code)).toBe(true);
    }
    expect(isPersonalizationErrorCode('NOPE')).toBe(false);
    expect(isPersonalizationErrorCode(undefined)).toBe(false);
  });

  it('mirrors the backend tier-walk unions', () => {
    const walk = readFileSync(path.resolve(__dirname, '../../../applications/src/services/personalization/contracts/tier-walk.ts'), 'utf8');
    const from: TierResolvedFrom[] = ['explicit', 'doctor', 'department', 'tenant', 'default', 'none'];
    const via: TierResolvedVia[] = ['choice', 'binding', 'workflow', 'tenant-default', 'builtin', 'profile'];
    for (const v of [...from, ...via]) expect(walk).toContain(`'${v}'`);
  });

  it('types the two consultation read models', () => {
    const template: ResolvedConsultationTemplateView = {
      slug: 's',
      name: null,
      versionNumber: null,
      documentTemplateVersionId: null,
      resolvedFrom: 'default',
      resolvedVia: 'builtin',
      matchedVisitTypeKey: null,
      visitTypeKey: 'new-visit',
      overrideSlug: null,
      enforced: false,
    };
    const style: WritingStyleProvenance = { resolvedFrom: 'none', profileKind: null, profileId: null, styleApplied: false, rulesApplied: false };
    expect(template.resolvedVia).toBe('builtin');
    expect(style.resolvedFrom).toBe('none');
  });
});
