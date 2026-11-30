/**
 * TASK-1188 P3-OD-2 — the reaper push-back accepts the vLLM pool's measured decode per segment.
 * `UsageSegment.to_dict()` (lane 3d-py) adds `engine_ms` / `engine_device` ONLY when measured
 * (omitted, never null, otherwise). The pipe runs `forbidNonWhitelisted`, so undeclared they would
 * 400 the whole push-back.
 */
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';

import { SttStreamingUsagePushbackRequest } from '../dto/stt-streaming-usage.request';

const pipeCfg = { transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true } as const;
const transform = async (body: Record<string, unknown>) =>
  new ValidationPipe(pipeCfg).transform(plainToInstance(SttStreamingUsagePushbackRequest, body), {
    type: 'body',
    metatype: SttStreamingUsagePushbackRequest,
  } as never);

const body = (segment: Record<string, unknown>) => ({
  session_id: 's-1',
  tenant_id: 't-1',
  consultation_id: 'c-1',
  user_id: 'u-1',
  pipeline_id: 'p-1',
  closed_at: '2026-11-23T10:01:30',
  audio_seconds: 22.5,
  session_seconds: 30.0,
  engine: 'vllm',
  deployment: 'SELF_HOSTED',
  interrupted: false,
  segments: [
    {
      engine: 'vllm',
      deployment: 'SELF_HOSTED',
      audio_seconds: 22.5,
      session_seconds: 30.0,
      connection_id: null,
      processing_seconds: 2.5,
      device: 'cpu',
      request_bytes: 96000,
      response_bytes: 800,
      byte_source: 'wire',
      ...segment,
    },
  ],
});

describe('SttStreamingUsageSegmentRequest — TASK-1188 measured engine time', () => {
  it('accepts engine_ms and engine_device on a segment', async () => {
    const out = (await transform(body({ engine_ms: 1200, engine_device: 'cuda' }))) as SttStreamingUsagePushbackRequest;
    expect(out.segments?.[0]).toMatchObject({ engine_ms: 1200, engine_device: 'cuda' });
  });

  it('accepts a segment without them', async () => {
    const out = (await transform(body({}))) as SttStreamingUsagePushbackRequest;
    expect(out.segments?.[0].engine_ms).toBeUndefined();
  });

  it('refuses a negative engine_ms or an unknown device', async () => {
    await expect(transform(body({ engine_ms: -5, engine_device: 'cuda' }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(transform(body({ engine_ms: 5, engine_device: 'tpu' }))).rejects.toBeInstanceOf(BadRequestException);
  });
});
