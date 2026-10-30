import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { UpdateConsultationRequest } from '../update-consultation.request';

// TASK-1102 W4 B2 — `departmentId: null` on PATCH means "re-resolve the doctor's default department".
describe('UpdateConsultationRequest.departmentId (TASK-1102)', () => {
  it('accepts null and documents it as nullable', async () => {
    const dto = plainToInstance(UpdateConsultationRequest, { departmentId: null });
    expect(await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).toHaveLength(0);
    const meta = Reflect.getMetadata('swagger/apiModelProperties', UpdateConsultationRequest.prototype, 'departmentId') as {
      nullable?: boolean;
      description?: string;
    };
    expect(meta.nullable).toBe(true);
    expect(meta.description).toMatch(/null/i);
  });

  it('still rejects a non-string value', async () => {
    const dto = plainToInstance(UpdateConsultationRequest, { departmentId: 42 });
    expect(await validate(dto)).not.toHaveLength(0);
  });
});
