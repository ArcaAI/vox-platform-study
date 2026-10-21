/**
 * TASK-1081 — `GET admin/document-templates/:id/usage`. Inherits the class gate
 * (`manage:DocumentTemplate`, off the API-key surface, `svc:admin:document-template:manage`).
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { API_KEY_FORBIDDEN, REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { Reflector } from '@nestjs/core';
import { DocumentTemplateAdminController } from '../document-template.controller';

describe('DocumentTemplateAdminController — GET admin/document-templates/:id/usage', () => {
  it('is a GET mounted at :id/usage and inherits manage:DocumentTemplate', () => {
    const handler = DocumentTemplateAdminController.prototype.getUsage;
    expect(Reflect.getMetadata('path', handler)).toBe(':id/usage');
    expect(Reflect.getMetadata('method', handler)).toBe(0);
    expect(new Reflector().getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [handler, DocumentTemplateAdminController])).toEqual([
      { action: 'manage', subject: 'DocumentTemplate' },
    ]);
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, DocumentTemplateAdminController)).toBe(true);
  });

  it('delegates to the usage service with the template id', async () => {
    const usage = { count: 1, isTenantDefault: true, agents: [], workflows: [] };
    const templateUsage = { documentTemplateUsage: vi.fn(async () => usage) };
    const controller = new DocumentTemplateAdminController({} as never, templateUsage as never);

    expect(await controller.getUsage('doc-1')).toBe(usage);
    expect(templateUsage.documentTemplateUsage).toHaveBeenCalledWith('doc-1');
  });

  it('lets the 404 for a foreign / unknown id through', async () => {
    const templateUsage = { documentTemplateUsage: vi.fn().mockRejectedValue(new NotFoundException()) };
    const controller = new DocumentTemplateAdminController({} as never, templateUsage as never);

    await expect(controller.getUsage('doc-x')).rejects.toBeInstanceOf(NotFoundException);
  });
});
