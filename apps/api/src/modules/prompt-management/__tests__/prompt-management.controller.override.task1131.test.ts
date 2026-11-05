/**
 * TASK-1131 — `POST admin/prompt-templates/:id/approve` with `override`.
 *
 * The controller stays a pass-through: the gate is imperative in the service, so what is pinned here is
 * that `override` reaches it whole, that no decorator widened the route, and that the outcomes are documented.
 */
import { describe, expect, it, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
// `@nestjs/swagger` does not export its constants; the key is stable (see apiEndpoint.decorator.test.ts).
const API_RESPONSE = 'swagger/apiResponse';
import { API_KEY_FORBIDDEN, REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators';
import { PromptManagementController } from '../prompt-management.controller';

const override = { reason: 'Reviewed by clinical lead; the judge misread a date rule.', password: 'secret' };

function build() {
  const service = { approveTemplate: vi.fn().mockResolvedValue({ id: 'tpl-1', status: 'APPROVED' }) };
  return { service, controller: new PromptManagementController(service as never, { promptTemplateUsage: vi.fn() } as never) };
}

const reflector = new Reflector();
const handler = PromptManagementController.prototype.approve as unknown as (...args: unknown[]) => unknown;

describe('PromptManagementController.approve — override (TASK-1131)', () => {
  it('forwards the override to the service with the If-Match version folded over the body', async () => {
    const { service, controller } = build();
    await controller.approve('tpl-1', { override, expectedVersion: 99 } as never, 7);
    expect(service.approveTemplate).toHaveBeenCalledWith('tpl-1', { override, expectedVersion: 7 });
  });

  it('keeps the route’s existing guards: class-level manage:PromptTemplate, If-Match, API keys refused', () => {
    expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [handler, PromptManagementController])).toEqual([{ action: 'manage', subject: 'PromptTemplate' }]);
    expect(reflector.get(REQUIRES_IF_MATCH_KEY, handler)).toBe(true);
    expect(reflector.getAllAndOverride(API_KEY_FORBIDDEN, [handler, PromptManagementController])).toBe(true);
  });

  it('documents every outcome of the override', () => {
    const responses = Reflect.getMetadata(API_RESPONSE, handler) as Record<string, { description?: string }>;
    expect(responses['400']?.description).toMatch(/override/);
    expect(responses['401']?.description).toMatch(/step-up/);
    expect(responses['403']?.description).toMatch(/override/);
    expect(responses['409']?.description).toMatch(/PROMPT_SCREENING_REFUSED/);
    expect(responses['409']?.description).toMatch(/offScopeWindows/);
    expect(responses['503']?.description).toMatch(/PROMPT_SCREENING_UNAVAILABLE/);
  });
});
