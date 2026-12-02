import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/**
 * Upload fixtures for `transcribeFile` tests.
 *
 * TASK-1184 F-T2R-2 — the batch route SPOOLS an upload to disk (multer disk storage) instead of
 * buffering it, and reads `file.path` + `file.size`, never `file.buffer`. A fixture is therefore a
 * real file on disk, shaped like what the spool engine hands the handler. The handler deletes the
 * file when it finishes, so build a FRESH fixture per call: one shared across two calls is gone
 * by the second.
 */

const fixtureDir = mkdtempSync(join(tmpdir(), 'hope-test-uploads-'));

/** `bytes` written to a temp file, as a disk-spooled multer file (no `buffer`). */
export function spooledUpload(bytes: Buffer, overrides: Partial<Express.Multer.File> = {}): Express.Multer.File {
  const path = join(fixtureDir, randomUUID());
  writeFileSync(path, bytes);
  return {
    fieldname: 'file',
    destination: fixtureDir,
    filename: basename(path),
    path,
    size: bytes.length,
    mimetype: 'audio/wav',
    originalname: 'visit.wav',
    ...overrides,
  } as Express.Multer.File;
}

/** The 44-byte header of a 16 kHz mono 16-bit WAV that DECLARES `seconds` of audio. */
export function wavHeader(seconds: number): Buffer {
  const sampleRate = 16000;
  const byteRate = sampleRate * 2; // mono, 16-bit
  const dataSize = Math.round(seconds * byteRate);

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  return header;
}

/**
 * A parseable WAV upload.
 *
 * The upload route measures duration from the container header and FAILS CLOSED when it cannot
 * read one, so tests about pipeline resolution, tenant resolution or dispatch must hand it a file
 * whose header actually declares a length.
 *
 * The payload is elided: `size` reports what the file WOULD weigh, while the file on disk holds
 * the 44-byte header alone, so a 60-minute fixture costs 44 bytes instead of 115 MB. The duration
 * probe reads the header, and the size check reads `file.size`; neither touches the samples.
 */
export function wavFixture(seconds: number, overrides: Partial<Express.Multer.File> = {}): Express.Multer.File {
  return spooledUpload(wavHeader(seconds), { size: 44 + Math.round(seconds * 32000), ...overrides });
}
