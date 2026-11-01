/**
 * TASK-1103 (W2 review fix) — the summary-tag routes are BOUND to their consultation.
 *
 * Before: `GET :id/summary/:contextItemId/tags` read the tags of ANY item of the tenant (access was
 * checked on `:id` only), and `DELETE …/tags/:tagId` checked only `tag.resourceId === contextItemId`,
 * so an EMR-sync tag (resourceType `ContextItemVersion`) whose resourceId happened to match — or any
 * item of another consultation put under `:id` — could be read or deleted. Now the item must belong
 * to `:id` (404 otherwise) and a deletable tag must be a `ContextItem` tag of that item.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { ResourceType } from '@arcaai/domains';
import { ConsultationController } from '../consultation.controller';

const CONSULT = '90000000-0000-0000-0001-000000000001';
const OTHER_CONSULT = '90000000-0000-0000-0001-000000000002';
const ITEM = '90000000-0000-0000-0002-000000000001';
const TAG_ID = '90000000-0000-0000-0003-000000000001';

/* eslint-disable @typescript-eslint/no-explicit-any */
function build(opts: { itemConsultation?: string; tag?: Record<string, unknown> } = {}) {
  const itemConsultation = opts.itemConsultation ?? CONSULT;
  const contextService = {
    assertContextItemOfConsultation: vi.fn(async (_item: string, consultationId: string) => {
      if (consultationId !== itemConsultation) throw new NotFoundException('Resource not found');
    }),
  };
  const tag = {
    id: TAG_ID,
    tenantId: 't',
    resourceTypeName: ResourceType.ContextItem,
    resourceId: ITEM,
    tagKey: 'label',
    tagValue: 'reviewed',
    ...(opts.tag ?? {}),
  };
  const tagService = {
    fetchByResource: vi.fn(async () => []),
    create: vi.fn(async (input: Record<string, unknown>) => ({ ...tag, ...input })),
    fetchById: vi.fn(async () => tag),
    deleteById: vi.fn(async () => undefined),
  };
  const controller = Object.create(ConsultationController.prototype) as ConsultationController;
  Object.assign(controller, {
    contextService,
    tagService,
    cls: { get: vi.fn(() => 't') },
    verifyConsultationAccess: vi.fn(async () => ({ id: CONSULT })),
    verifyConsultationOwnership: vi.fn(async () => ({ id: CONSULT })),
  });
  return { controller, contextService, tagService };
}

describe('GET :id/summary/:contextItemId/tags', () => {
  it('reads the tags of an item of THIS consultation', async () => {
    const { controller, tagService, contextService } = build();
    await expect(controller.getSummaryTags(CONSULT, ITEM)).resolves.toEqual([]);
    expect(contextService.assertContextItemOfConsultation).toHaveBeenCalledWith(ITEM, CONSULT);
    expect(tagService.fetchByResource).toHaveBeenCalledWith(ResourceType.ContextItem, ITEM);
  });

  it('404 for an item of another consultation — no tag read', async () => {
    const { controller, tagService } = build({ itemConsultation: OTHER_CONSULT });
    await expect(controller.getSummaryTags(CONSULT, ITEM)).rejects.toBeInstanceOf(NotFoundException);
    expect(tagService.fetchByResource).not.toHaveBeenCalled();
  });
});

describe('POST :id/summary/:contextItemId/tags', () => {
  it('tags an item of THIS consultation', async () => {
    const { controller, tagService, contextService } = build();
    await controller.tagSummary(CONSULT, ITEM, { tagKey: 'label', tagValue: 'reviewed' } as any);
    expect(contextService.assertContextItemOfConsultation).toHaveBeenCalledWith(ITEM, CONSULT);
    expect(tagService.create).toHaveBeenCalledWith(expect.objectContaining({ resourceTypeName: ResourceType.ContextItem, resourceId: ITEM }));
  });

  it('404 for an item of another consultation — nothing created', async () => {
    const { controller, tagService } = build({ itemConsultation: OTHER_CONSULT });
    await expect(controller.tagSummary(CONSULT, ITEM, { tagKey: 'label', tagValue: 'reviewed' } as any)).rejects.toBeInstanceOf(NotFoundException);
    expect(tagService.create).not.toHaveBeenCalled();
  });
});

describe('DELETE :id/summary/:contextItemId/tags/:tagId', () => {
  it('deletes a ContextItem tag of an item of THIS consultation', async () => {
    const { controller, tagService } = build();
    await controller.deleteSummaryTag(CONSULT, ITEM, TAG_ID);
    expect(tagService.deleteById).toHaveBeenCalledWith(TAG_ID);
  });

  it('404 for an item of another consultation — nothing deleted', async () => {
    const { controller, tagService } = build({ itemConsultation: OTHER_CONSULT });
    await expect(controller.deleteSummaryTag(CONSULT, ITEM, TAG_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(tagService.deleteById).not.toHaveBeenCalled();
  });

  it('404 for an EMR-sync tag (resourceType ContextItemVersion), even when its resourceId matches', async () => {
    const { controller, tagService } = build({
      tag: { resourceTypeName: ResourceType.ContextItemVersion, tagKey: 'external-sync:behive' },
    });
    await expect(controller.deleteSummaryTag(CONSULT, ITEM, TAG_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(tagService.deleteById).not.toHaveBeenCalled();
  });

  it('404 for a tag of another item', async () => {
    const { controller, tagService } = build({ tag: { resourceId: 'another-item' } });
    await expect(controller.deleteSummaryTag(CONSULT, ITEM, TAG_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(tagService.deleteById).not.toHaveBeenCalled();
  });
});
