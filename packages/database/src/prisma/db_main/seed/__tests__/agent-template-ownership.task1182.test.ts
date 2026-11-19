/**
 * TASK-1182 follow-up — a seeded agent binds prompt templates its OWN tenant owns.
 *
 * Content is cloned per tenant and never read across tenants at run time (TASK-890 OD-M), and
 * `PromptTemplate` is not in `SYSTEM_SHARED_READ_MODELS`. An agent whose instruction names another
 * tenant's template seeds fine (the seeder reads unscoped) but cannot be branched, validated or
 * republished by its tenant: the scoped read in `AgentService` answers `TEMPLATE_NOT_FOUND`. Found
 * 2026-11-17 on the local test stack: Global's `case-notes-pre-summary` v1 bound SYSTEM's `…0040`.
 *
 * Hermetic: seed constants only.
 */
import { describe, expect, it } from 'vitest';

import {
  CUSTOMER_PROMPT_TEMPLATES,
  DEFAULT_PROMPT_TEMPLATES,
  GENERAL_MEDICINE_SUMMARY_TEMPLATES,
  GLOBAL_PRE_SUMMARY_DEFAULT_TEMPLATES,
  OUTPUT_LANGUAGE_POLICY_TEMPLATES,
} from '../07-prompt-template';
import { ARCAAI_CLINICAL_TEMPLATES, ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE, ARCAAI_SAME_DAY_RETURN_TEMPLATE } from '../07b-arcaai-clinical-templates';
import { SYSTEM_LIVE_SOAP_TEMPLATE } from '../07c-live-agent-defaults';
import { SYSTEM_DEPT_FREE_PRE_SUMMARY_TEMPLATE } from '../07d-dept-free-pre-summary-default';
import { GLOBAL_AGENT_SPECS, PLATFORM_AGENT_SPECS, PRE_SUMMARY_AGENT_SLUG, type SeedAgentSpec } from '../25-agents';
import { boundTemplateIdsOf } from '../26-tenant-reference-set';
import { ARCAAI_AGENT_SPECS, ARCAAI_FINALIZATION_AGENT_SPEC } from '../29-arcaai-agents-and-workflows';
import { SEED_TENANT_ID } from '../00-constants';

const ownerById = new Map<string, string>();
for (const row of [
  ...DEFAULT_PROMPT_TEMPLATES,
  ...(CUSTOMER_PROMPT_TEMPLATES as unknown as Array<{ id: string; tenantId: string }>),
  ...GENERAL_MEDICINE_SUMMARY_TEMPLATES,
  ...GLOBAL_PRE_SUMMARY_DEFAULT_TEMPLATES,
  ...OUTPUT_LANGUAGE_POLICY_TEMPLATES,
  ...ARCAAI_CLINICAL_TEMPLATES,
  ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE,
  ARCAAI_SAME_DAY_RETURN_TEMPLATE,
  SYSTEM_LIVE_SOAP_TEMPLATE,
  SYSTEM_DEPT_FREE_PRE_SUMMARY_TEMPLATE,
] as unknown as Array<{ id: string; tenantId: string }>)
  ownerById.set(row.id, row.tenantId);

const specs: SeedAgentSpec[] = [...GLOBAL_AGENT_SPECS, ...PLATFORM_AGENT_SPECS, ...ARCAAI_AGENT_SPECS, ARCAAI_FINALIZATION_AGENT_SPEC];

describe('TASK-1182 — seeded agents bind templates of their own tenant', () => {
  it('every bound template is seeded under the agent tenant', () => {
    const crossTenant: string[] = [];
    for (const spec of specs) {
      for (const templateId of boundTemplateIdsOf(spec.instruction as Record<string, unknown> | null)) {
        const owner = ownerById.get(templateId);
        if (owner !== spec.tenantId) crossTenant.push(`${spec.tenantId}/${spec.slug} -> ${templateId} (owner ${owner ?? 'unseeded'})`);
      }
    }
    expect(crossTenant).toEqual([]);
  });

  it("Global's case-notes-pre-summary binds a Global-owned template", () => {
    const spec = GLOBAL_AGENT_SPECS.find((s) => s.slug === PRE_SUMMARY_AGENT_SLUG)!;
    const [templateId] = boundTemplateIdsOf(spec.instruction as Record<string, unknown> | null);
    expect(ownerById.get(templateId!)).toBe(SEED_TENANT_ID);
  });
});
