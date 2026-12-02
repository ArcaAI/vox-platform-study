/**
 * TASK-1188 P3-OD-2 — `PATCH /api/v1/internal/stt/jobs/:id/complete` accepts the vLLM pool's own
 * measured decode time. apps/stt (lane 3d-py, `gateway.py::complete_job`) adds `engineMs` (>= 0) and
 * `engineDevice` only when measured; the global pipe runs `forbidNonWhitelisted`, so undeclared they
 * would 400 the whole completion callback and lose the transcript.
 */
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';

import { InternalCompleteJobRequest } from '../dto/internal.request';

const pipeCfg = { transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true } as const;

const transform = async (body: Record<string, unknown>) =>
  new ValidationPipe(pipeCfg).transform(plainToInstance(InternalCompleteJobRequest, body), {
    type: 'body',
    metatype: InternalCompleteJobRequest,
  } as never);

const vllmCompletion = (over: Record<string, unknown> = {}) => ({
  resultText: 'the patient reports intermittent chest pain',
  durationSeconds: 42.5,
  processingTimeSeconds: 3.2,
  engine: 'vllm',
  deployment: 'SELF_HOSTED',
  device: 'cpu',
  requestBytes: 1_380_000,
  responseBytes: 2048,
  byteSource: 'wire',
  engineMs: 1840.5,
  engineDevice: 'cuda',
  ...over,
});

describe('InternalCompleteJobRequest — TASK-1188 measured engine time', () => {
  it('accepts engineMs and engineDevice', async () => {
    const out = (await transform(vllmCompletion())) as InternalCompleteJobRequest;
    expect(out.engineMs).toBe(1840.5);
    expect(out.engineDevice).toBe('cuda');
  });

  it('still accepts a completion without them (every engine but the vLLM pool)', async () => {
    const { engineMs: _ms, engineDevice: _device, ...rest } = vllmCompletion();
    const out = (await transform(rest)) as InternalCompleteJobRequest;
    expect(out.engineMs).toBeUndefined();
  });

  it('refuses a negative engineMs and a device outside the alphabet', async () => {
    await expect(transform(vllmCompletion({ engineMs: -1 }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(transform(vllmCompletion({ engineDevice: 'gpu' }))).rejects.toBeInstanceOf(BadRequestException);
  });
});
