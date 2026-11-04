/**
 * TASK-1143 — the admin session-detail routes: every one a documented GET under the admin plane,
 * validated by the global pipe, delegating to the history service. The gate, tenancy and audit are
 * the service's and are tested there.
 */
import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminConsultationRecordingQuery,
  AdminConsultationTranscriptQuery,
  SERVICE_ACCOUNT_FORBIDDEN,
  SERVICE_ACCOUNT_REQUIRED_SCOPES,
} from '@arcaai/applications';
import { createGlobalValidationPipe } from '../../../filters/validation-violations';
import { AdminConsultationHistoryController } from '../admin-consultation-history.controller';

async function validate<T>(metatype: new () => T, value: unknown): Promise<T> {
  return createGlobalValidationPipe().transform(plainToInstance(metatype, value), { type: 'query', metatype } as never) as Promise<T>;
}

const ID = 'cons-1';
const history = () => ({
  getRecording: vi.fn().mockResolvedValue({ parts: [] }),
  getTranscript: vi.fn().mockResolvedValue({ items: [] }),
  listAttachments: vi.fn().mockResolvedValue([]),
  getAttachment: vi.fn().mockResolvedValue({}),
  getRecap: vi.fn().mockResolvedValue({}),
  getNoteProvenance: vi.fn().mockResolvedValue({}),
});

const ROUTES = {
  getRecording: ':id/recording',
  getTranscript: ':id/transcript',
  listAttachments: ':id/attachments',
  getAttachment: ':id/attachments/:attachmentId',
  getRecap: ':id/encounters/:seq/recap',
  getNoteProvenance: ':id/notes/:noteId/provenance',
} as const;

describe('route shape', () => {
  it.each(Object.entries(ROUTES))('%s is a documented GET %s with a 4xx response', (handler, path) => {
    const target = AdminConsultationHistoryController.prototype[handler as keyof AdminConsultationHistoryController] as object;
    expect(Reflect.getMetadata('path', target)).toBe(path);
    expect(Reflect.getMetadata('method', target)).toBe(0);
    const operation = Reflect.getMetadata('swagger/apiOperation', target);
    expect(operation.summary).toBeTruthy();
    expect(operation.description).toBeTruthy();
    const responses = Reflect.getMetadata('swagger/apiResponse', target);
    expect(Object.keys(responses)).toEqual(expect.arrayContaining(['200', '403', '404']));
  });
});

// OD-4 limits these screens to people: a service account holding the plane's scope is refused the
// presigned audio and the decrypted text. The older routes of this controller keep their scope.
describe('machine credentials', () => {
  const methodOf = (handler: string) => AdminConsultationHistoryController.prototype[handler as keyof AdminConsultationHistoryController] as object;

  it.each(Object.keys(ROUTES))('%s refuses a service account', (handler) => {
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_FORBIDDEN, methodOf(handler))).toBe(true);
  });

  it.each(['getActivity', 'listVersions', 'getVersion', 'diff', 'listRuns', 'getNoteCoverageGaps'])('%s is left as it was', (handler) => {
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_FORBIDDEN, methodOf(handler))).toBeUndefined();
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_REQUIRED_SCOPES, AdminConsultationHistoryController)).toEqual(['svc:admin:consultation-admin:manage']);
  });
});

describe('delegation', () => {
  it('recording', async () => {
    const service = history();
    const controller = new AdminConsultationHistoryController(service as never);
    await controller.getRecording(ID, { resign: true });
    expect(service.getRecording).toHaveBeenCalledWith(ID, { resign: true });
  });

  it('transcript', async () => {
    const service = history();
    const controller = new AdminConsultationHistoryController(service as never);
    await controller.getTranscript(ID, { limit: 10, seqs: [7] });
    expect(service.getTranscript).toHaveBeenCalledWith(ID, { limit: 10, seqs: [7] });
  });

  it('attachments', async () => {
    const service = history();
    const controller = new AdminConsultationHistoryController(service as never);
    await controller.listAttachments(ID);
    await controller.getAttachment(ID, 'att-1');
    expect(service.listAttachments).toHaveBeenCalledWith(ID);
    expect(service.getAttachment).toHaveBeenCalledWith(ID, 'att-1');
  });

  it('recap goes through the admin plane, and refuses a bad encounter number', async () => {
    const service = history();
    const controller = new AdminConsultationHistoryController(service as never);
    await controller.getRecap(ID, 2);
    expect(service.getRecap).toHaveBeenCalledWith(ID, 2, { admin: true });
    await expect(controller.getRecap(ID, 0)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('provenance', async () => {
    const service = history();
    const controller = new AdminConsultationHistoryController(service as never);
    await controller.getNoteProvenance(ID, 'note-1');
    expect(service.getNoteProvenance).toHaveBeenCalledWith(ID, 'note-1');
  });
});

describe('query validation', () => {
  it('reads resign as a boolean', async () => {
    expect((await validate(AdminConsultationRecordingQuery, { resign: 'true' })).resign).toBe(true);
    await expect(validate(AdminConsultationRecordingQuery, { resign: 'maybe' })).rejects.toBeTruthy();
  });

  it('reads seqs as a list of positive integers, at most one page', async () => {
    expect((await validate(AdminConsultationTranscriptQuery, { seqs: '7, 8,12' })).seqs).toEqual([7, 8, 12]);
    await expect(validate(AdminConsultationTranscriptQuery, { seqs: '7,x' })).rejects.toBeTruthy();
    await expect(validate(AdminConsultationTranscriptQuery, { seqs: '0' })).rejects.toBeTruthy();
    await expect(validate(AdminConsultationTranscriptQuery, { seqs: Array.from({ length: 51 }, (_, i) => i + 1).join(',') })).rejects.toBeTruthy();
  });

  it('bounds limit and refuses undeclared fields', async () => {
    expect((await validate(AdminConsultationTranscriptQuery, { limit: '50' })).limit).toBe(50);
    await expect(validate(AdminConsultationTranscriptQuery, { limit: '51' })).rejects.toBeTruthy();
    await expect(validate(AdminConsultationTranscriptQuery, { q: 'chest pain' })).rejects.toBeTruthy();
  });
});
