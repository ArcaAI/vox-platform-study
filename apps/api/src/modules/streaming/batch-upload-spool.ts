/**
 * Disk spool for the batch transcribe upload (TASK-1184 F-T2R-2).
 *
 * WHY. multer's default MEMORY storage holds a whole upload in a Buffer, and the batch route then
 * hashed, probed and uploaded that Buffer. On the lab (E-17 T2-R) five concurrent 100 MB uploads
 * OOMKilled a 2 GiB api pod. The route now spools each upload to a private temp directory and
 * reads it back as a stream, so memory per upload is a few MiB whatever its size.
 *
 * WHY NOT `multer.diskStorage()`. `multer` is a dependency of `@nestjs/platform-express`, not of
 * this app, so it is not importable here. The engine below is the same contract (multer's
 * `StorageEngine`: `_handleFile` / `_removeFile`), written to the two properties this route
 * needs: a directory only the process user can read (0700, files 0600) and unguessable names.
 *
 * Cleanup is the HANDLER's job (`removeSpooledUpload` in a `finally`), on every exit. multer
 * itself calls `_removeFile` only when it aborts the request (e.g. the size limit).
 */
import { Logger } from '@nestjs/common';
import type { MulterModuleOptions } from '@nestjs/platform-express';
import type { Request } from 'express';
import type { StorageEngine } from 'multer';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fsp } from 'node:fs';
import type { WriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

/** Where batch uploads are spooled: a dedicated directory under the OS temp dir. */
export const BATCH_UPLOAD_SPOOL_DIR = join(tmpdir(), 'hope-batch-uploads');

const logger = new Logger('BatchUploadSpool');

/** multer storage engine: streams each file to `<dir>/<32 hex chars>`, never into memory. */
export class BatchUploadSpoolStorage implements StorageEngine {
  private ready: Promise<void> | undefined;
  /** Write streams still open, so `_removeFile` can wait for the descriptor before unlinking. */
  private readonly open = new WeakMap<Express.Multer.File, WriteStream>();

  constructor(private readonly dir: string = BATCH_UPLOAD_SPOOL_DIR) {}

  /** Create the directory once, lazily, private to the process user. */
  private ensureDir(): Promise<void> {
    this.ready ??= fsp
      .mkdir(this.dir, { recursive: true, mode: 0o700 })
      // `mode` applies only to a directory mkdir creates; tighten one that already existed too.
      .then(() => fsp.chmod(this.dir, 0o700))
      .catch((error: unknown) => {
        this.ready = undefined; // let the next upload retry
        throw error;
      });
    return this.ready;
  }

  _handleFile(_req: Request, file: Express.Multer.File, callback: (error?: unknown, info?: Partial<Express.Multer.File>) => void): void {
    this.ensureDir()
      .then(async () => {
        const filename = randomBytes(16).toString('hex');
        const path = join(this.dir, filename);
        // `wx`: never follow or overwrite an existing entry under the random name.
        const out = createWriteStream(path, { flags: 'wx', mode: 0o600 });
        file.path = path;
        this.open.set(file, out);
        out.once('close', () => this.open.delete(file));
        await pipeline(file.stream, out);
        callback(null, { destination: this.dir, filename, path, size: out.bytesWritten });
      })
      .catch((error: unknown) => callback(error));
  }

  _removeFile(_req: Request, file: Express.Multer.File, callback: (error: Error | null) => void): void {
    const path = file.path;
    const unlink = () =>
      void fsp.unlink(path).then(
        () => callback(null),
        (error: NodeJS.ErrnoException) => callback(error.code === 'ENOENT' ? null : error),
      );
    if (!path) return callback(null);

    const out = this.open.get(file);
    if (!out || out.closed) return unlink();
    out.once('close', unlink);
    out.destroy();
  }
}

/** The `FileInterceptor` options for the batch upload: disk spool + the static size ceiling. */
export function batchUploadMulterOptions(fileSize: number, dir: string = BATCH_UPLOAD_SPOOL_DIR): MulterModuleOptions {
  return { storage: new BatchUploadSpoolStorage(dir), limits: { fileSize } };
}

/** sha256 (hex) of a file, streamed: the same value `createHash('sha256').update(bytes)` gives. */
export async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * Remove a spooled upload. Never throws: a temp file that outlives its request is a disk-space
 * problem to log, not a reason to fail a request that already has its answer. A file that is
 * already gone needs no warning.
 */
export async function removeSpooledUpload(path: string): Promise<void> {
  try {
    await fsp.unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    logger.warn(`Could not remove spooled upload ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
