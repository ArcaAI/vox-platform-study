/**
 * The 256 KiB cap on the telemetry ingest routes is reachable at all only if the JSON parser on
 * those paths admits more than Express' 100 kB default — and refuses above 256 KiB with a 413
 * (not a 500) before any handler runs.
 */
import 'reflect-metadata';
import { Body, Controller, Module, Post, Req } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { AllExceptionsFilter } from '../../../filters/all-exceptions.filter';
import { applyTelemetryBodyLimit, TELEMETRY_BODY_LIMIT_PATH } from '../telemetry-body-limit';

@Controller()
class EchoController {
  @Post('telemetry/v1/traces')
  traces(@Body() body: { pad: string }, @Req() req: { rawBody?: Buffer }) {
    return { n: body.pad.length, raw: req.rawBody?.length ?? 0 };
  }
  @Post('telemetry/v1/logs')
  logs(@Body() body: { pad: string }, @Req() req: { rawBody?: Buffer }) {
    return { n: body.pad.length, raw: req.rawBody?.length ?? 0 };
  }
  @Post('other')
  other(@Body() body: { pad: string }) {
    return { n: body.pad.length };
  }
}

@Module({ controllers: [EchoController], providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }] })
class EchoModule {}

async function boot() {
  const app = await NestFactory.create(EchoModule, { logger: false, rawBody: true });
  app.setGlobalPrefix('api/v1');
  applyTelemetryBodyLimit(app);
  await app.init();
  return app;
}

const body = (bytes: number) => ({ pad: 'x'.repeat(bytes) });

describe('telemetry ingest body limit', () => {
  it('covers both signals under one path prefix', () => {
    expect(TELEMETRY_BODY_LIMIT_PATH).toBe('/api/v1/telemetry/v1');
  });

  it('accepts a ~200 KiB export on both signals and still captures the raw body', async () => {
    const app = await boot();
    for (const signal of ['traces', 'logs']) {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/telemetry/v1/${signal}`)
        .send(body(200 * 1024));
      expect(res.status).toBe(201);
      const sent = Buffer.byteLength(JSON.stringify(body(200 * 1024)));
      expect(res.body).toEqual({ n: 200 * 1024, raw: sent });
    }
    await app.close();
  });

  it('refuses an export over 256 KiB with 413', async () => {
    const app = await boot();
    const res = await request(app.getHttpServer())
      .post('/api/v1/telemetry/v1/traces')
      .send(body(257 * 1024));
    expect(res.status).toBe(413);
    await app.close();
  });

  it('leaves every other route on the default limit', async () => {
    const app = await boot();
    const res = await request(app.getHttpServer())
      .post('/api/v1/other')
      .send(body(200 * 1024));
    expect(res.status).toBe(413);
    await app.close();
  });
});
