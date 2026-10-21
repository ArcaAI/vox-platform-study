/**
 * TASK-1085 — `POST admin/prompt-templates/:id/test` (+ `/finalize`) with an `inline` unsaved edit.
 *
 * The controller stays a pass-through: the `inline` body reaches the service verbatim, the If-Match
 * header still folds over the finalize body, and the guards are the route's existing ones. The new
 * outcomes (409 screening refusal, 503 screening unavailable) are documented on the submit route.
 */
import { describe, expect, it, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
// `@nestjs/swagger` does not export its constants; the key is stable (see apiEndpoint.decorator.test.ts).
const API_RESPONSE = 'swagger/apiResponse';
import { API_KEY_FORBIDDEN, REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators';
import { PromptManagementController } from '../prompt-management.controller';

const inline = { content: 'Summarize {{topic}}.', variables: [{ name: 'topic', type: 'string', required: true }] };

function build() {
  const service = { startPromptTemplateTest: vi.fn().mockResolvedValue({ mode: 'dry-run', inline: true }), finalizePromptTemplateTest: vi.fn().mockResolvedValue({ inline: true }) };
  return { service, controller: new PromptManagementController(service as never, { promptTemplateUsage: vi.fn() } as never) };
}

const reflector = new Reflector();
const handler = (name: keyof PromptManagementController) => PromptManagementController.prototype[name] as unknown as (...args: unknown[]) => unknown;

describe('PromptManagementController — inline unsaved edit (TASK-1085)', () => {
  it('forwards the inline edit to the submit verbatim', async () => {
    const { service, controller } = build();
    await controller.testTemplate('tpl-1', { inline, dryRun: true } as never);
    expect(service.startPromptTemplateTest).toHaveBeenCalledWith('tpl-1', { inline, dryRun: true });
  });

  it('forwards the inline edit to finalize, with the If-Match version folded over the body', async () => {
    const { service, controller } = build();
    await controller.finalizeTestTemplate('tpl-1', { taskId: 't-1', inline } as never, 7);
    expect(service.finalizePromptTemplateTest).toHaveBeenCalledWith('tpl-1', { taskId: 't-1', inline, expectedVersion: 7 });
  });

  it('keeps the existing guards: update:PromptTemplate on both, If-Match on finalize, API keys refused', () => {
    for (const name of ['testTemplate', 'finalizeTestTemplate'] as const) {
      expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [handler(name), PromptManagementController])).toEqual([
        { action: 'update', subject: 'PromptTemplate' },
      ]);
    }
    expect(reflector.get(REQUIRES_IF_MATCH_KEY, handler('finalizeTestTemplate'))).toBe(true);
    expect(reflector.getAllAndOverride(API_KEY_FORBIDDEN, [handler('testTemplate'), PromptManagementController])).toBe(true);
  });

  it('documents the screening outcomes of an inline edit on the submit route (409 refused, 503 unavailable)', () => {
    const responses = Reflect.getMetadata(API_RESPONSE, handler('testTemplate')) as Record<string, { description?: string }>;
    expect(responses['409']?.description).toMatch(/PROMPT_SCREENING_REFUSED/);
    expect(responses['503']?.description).toMatch(/PROMPT_SCREENING_UNAVAILABLE/);
  });
});
