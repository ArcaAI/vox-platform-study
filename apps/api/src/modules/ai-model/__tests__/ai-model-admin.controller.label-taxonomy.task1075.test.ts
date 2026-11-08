/**
 * TASK-1075 — `PATCH admin/ai-models/:id` carries the NER hygiene `labelTaxonomy` field: the route
 * stays If-Match-guarded, forwards the nested object untouched with the header-folded version, and
 * documents the field plus the 403 platform-admin refusal.
 */
import { describe, expect, it, vi } from 'vitest';
import { AiModelAdminController } from '../ai-model-admin.controller';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators/requiresIfMatch.decorator';

const handler = AiModelAdminController.prototype.update;

describe('AiModelAdminController update — labelTaxonomy (TASK-1075)', () => {
  it('stays @RequiresIfMatch() (428 without the header, 412 on drift)', () => {
    expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, handler)).toBe(true);
  });

  it('forwards labelTaxonomy untouched with the If-Match version folded in', async () => {
    const update = vi.fn().mockResolvedValue({ id: 'm1', version: 5 });
    const controller = new AiModelAdminController({ update } as never, {} as never, {} as never, {} as never, {} as never);
    const labelTaxonomy = { stoplist: ['blood'], minChars: 3, lexicon: { MEDICATION: { terms: ['penicillin'] } } };

    await controller.update('m1', { labelTaxonomy, expectedVersion: 99 } as never, 4);

    expect(update).toHaveBeenCalledWith('m1', { labelTaxonomy, expectedVersion: 4 });
  });

  it('documents the labelTaxonomy field and the 403 platform-admin refusal', () => {
    const operation = Reflect.getMetadata('swagger/apiOperation', handler) as { description: string };
    expect(operation.description).toContain('labelTaxonomy');
    const responses = Reflect.getMetadata('swagger/apiResponse', handler) as Record<string, unknown>;
    expect(Object.keys(responses)).toEqual(expect.arrayContaining(['400', '403', '404', '412', '428']));
  });
});
