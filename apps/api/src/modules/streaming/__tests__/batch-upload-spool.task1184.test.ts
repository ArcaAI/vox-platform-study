/**
 * TASK-1184 F-T2R-2 — the disk spool behind the batch transcribe upload.
 *
 * Booted through the REAL `FileInterceptor` (multer + busboy) on a throwaway route, so what is
 * pinned is what the gateway does with a multipart body: the file lands on disk in a private
 * directory under a random name, the handler sees `path` + `size` and no `buffer`, and an upload
 * over the size limit is refused with 413 and leaves nothing behind.
 */
import 'reflect-metadata';
import { Controller, Logger, Module, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BATCH_UPLOAD_SPOOL_DIR, batchUploadMulterOptions, removeSpooledUpload, sha256OfFile } from '../batch-upload-spool';

const root = mkdtempSync(join(tmpdir(), 'spool-test-'));
// Not created up front: the engine creates it on first use, private to the process user.
const spoolDir = join(root, 'spool');
const LIMIT = 4096;
let seen: Express.Multer.File | undefined;

@Controller()
class UploadController {
  @Post('upload')
  @UseInterceptors(FileInterceptor('file', batchUploadMulterOptions(LIMIT, spoolDir)))
  upload(@UploadedFile() file: Express.Multer.File) {
    seen = { ...file };
    return { size: file.size };
  }
}

@Module({ controllers: [UploadController] })
class UploadModule {}

describe('batch upload spool', () => {
  let app: Awaited<ReturnType<typeof NestFactory.create>>;

  beforeAll(async () => {
    app = await NestFactory.create(UploadModule, { logger: false });
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });

  it('defaults to a dedicated directory under the OS temp dir', () => {
    expect(BATCH_UPLOAD_SPOOL_DIR.startsWith(tmpdir())).toBe(true);
    expect(BATCH_UPLOAD_SPOOL_DIR).not.toBe(tmpdir());
  });

  it('spools a multipart file to a 0700 directory under a random name, with no in-memory buffer', async () => {
    const bytes = Buffer.alloc(3000, 9);
    const res = await request(app.getHttpServer()).post('/upload').attach('file', bytes, { filename: 'visit.wav', contentType: 'audio/wav' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ size: 3000 });
    expect(seen?.buffer).toBeUndefined();
    expect(seen?.size).toBe(3000);
    expect(seen?.path.startsWith(spoolDir)).toBe(true);
    expect(basename(seen!.path)).toMatch(/^[0-9a-f]{32}$/);
    expect(readFileSync(seen!.path).equals(bytes)).toBe(true);
    expect(statSync(spoolDir).mode & 0o777).toBe(0o700);
    expect(statSync(seen!.path).mode & 0o777).toBe(0o600);
  });

  it('gives every upload its own file name', async () => {
    const server = app.getHttpServer();
    await request(server).post('/upload').attach('file', Buffer.from('a'), 'a.wav');
    const first = seen!.path;
    await request(server).post('/upload').attach('file', Buffer.from('b'), 'a.wav');
    expect(seen!.path).not.toBe(first);
  });

  it('refuses a file over the size limit with 413 and removes the partial spool file', async () => {
    const before = new Set(readdirSync(spoolDir));
    const res = await request(app.getHttpServer())
      .post('/upload')
      .attach('file', Buffer.alloc(LIMIT + 1), 'big.wav');

    expect(res.status).toBe(413);
    // Removal runs as part of multer's abort; give the unlink its tick.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readdirSync(spoolDir).filter((name) => !before.has(name))).toEqual([]);
  });

  it('hashes a spooled file to the same sha256 as its bytes in memory', async () => {
    const path = join(root, 'hash-me');
    const bytes = Buffer.from('some recording bytes');
    writeFileSync(path, bytes);
    await expect(sha256OfFile(path)).resolves.toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('removes a spooled file, and never throws when removal fails', async () => {
    const path = join(root, 'remove-me');
    writeFileSync(path, 'x');
    await removeSpooledUpload(path);
    expect(existsSync(path)).toBe(false);

    // Already gone: nothing to do, nothing to warn about.
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(removeSpooledUpload(path)).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();

    // A directory cannot be unlinked: warn, do not throw.
    const dir = join(root, 'not-a-file');
    mkdirSync(dir);
    await expect(removeSpooledUpload(dir)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
