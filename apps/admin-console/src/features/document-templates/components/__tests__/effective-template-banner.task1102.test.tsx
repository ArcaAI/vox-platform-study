/**
 * TASK-1102 (AC-2) — the banner explains the tier chain, not only "tenant default or SOAP". The pre-existing
 * sentences are kept (their tests in document-templates-screen.test.tsx are unchanged); this adds the chain.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DocumentTemplate } from '../../api/types';
import { effectiveTemplate } from '../../lib/effective-template';
import { EffectiveTemplateBanner } from '../effective-template-banner';

afterEach(cleanup);

const served: DocumentTemplate = {
  id: 't-1',
  tenantId: 'tnt-1',
  slug: 'soap_note',
  name: 'SOAP Note',
  description: null,
  status: 'PUBLISHED',
  pinnedVersionNumber: 2,
  isDefault: true,
  sourceTemplateSlug: null,
  templateLocked: false,
  version: 1,
  createdAt: '',
  updatedAt: '',
};

describe('EffectiveTemplateBanner — tier chain', () => {
  it('when the tenant default serves, says it is only one step of the chain and names the nearer tiers tried first', () => {
    render(<EffectiveTemplateBanner effective={effectiveTemplate([served])} />);
    const status = screen.getByRole('status');

    expect(within(status).getByText(/Generating “SOAP Note” \(v2\)/)).toBeDefined();
    expect(status.textContent).toMatch(/tenant default/i);
    expect(status.textContent).toMatch(/tried first/i);
    for (const tier of [/clinician’s choice/i, /doctor/i, /department/i, /tenant binding/i, /workflow/i]) {
      expect(status.textContent).toMatch(tier);
    }
    expect(status.textContent).toMatch(/Assignments tab/);
  });

  it('when the platform shape applies, says bindings and workflow templates still win over it', () => {
    render(<EffectiveTemplateBanner effective={effectiveTemplate([])} />);
    const status = screen.getByRole('status');

    expect(within(status).getByText('Generating the platform SOAP Note shape')).toBeDefined();
    expect(status.textContent).toMatch(/only when no binding, workflow template or tenant default applies/i);
  });
});
