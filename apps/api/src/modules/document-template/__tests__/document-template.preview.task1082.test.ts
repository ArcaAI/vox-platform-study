/**
 * TASK-1082 — `POST admin/document-templates/:id/preview`. Inherits the class gate
 * (`manage:DocumentTemplate`, off the API-key surface, `svc:admin:document-template:manage`).
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { API_KEY_FORBIDDEN, REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { Reflector } from '@nestjs/core';
import { DocumentTemplateAdminController } from '../document-template.controller';

describe('DocumentTemplateAdminController — POST admin/document-templates/:id/preview', () => {
  it('is a POST mounted at :id/preview answering 200 and inherits manage:DocumentTemplate', () => {
    const handler = DocumentTemplateAdminController.prototype.preview;
    expect(Reflect.getMetadata('path', handler)).toBe(':id/preview');
    expect(Reflect.getMetadata('method', handler)).toBe(1);
    expect(Reflect.getMetadata('__httpCode__', handler)).toBe(200);
    expect(new Reflector().getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [handler, DocumentTemplateAdminController])).toEqual([
      { action: 'manage', subject: 'DocumentTemplate' },
    ]);
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, DocumentTemplateAdminController)).toBe(true);
  });

  it('delegates to the service with the id and body', async () => {
    const result = { versionNumber: 2, compiledSchema: {}, sections: [], example: {} };
    const service = { preview: vi.fn(async () => result) };
    const controller = new DocumentTemplateAdminController(service as never, {} as never);

    expect(await controller.preview('doc-1', { versionNumber: 2 })).toBe(result);
    expect(service.preview).toHaveBeenCalledWith('doc-1', { versionNumber: 2 });
  });

  it('lets the 404 for a foreign / unknown id through', async () => {
    const service = { preview: vi.fn().mockRejectedValue(new NotFoundException()) };
    const controller = new DocumentTemplateAdminController(service as never, {} as never);
    await expect(controller.preview('x', {})).rejects.toBeInstanceOf(NotFoundException);
  });
});
