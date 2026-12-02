/**
 * Audio duration probe.
 *
 * The batch upload route enforces "each recording at most 60 minutes", so it
 * needs the DURATION of an uploaded buffer before it dispatches any work. This
 * probe reads it out of the container header — no decode, no dependency, no
 * subprocess.
 *
 * The fixtures below are synthesized byte-for-byte rather than checked in as
 * binaries: a header this code parses is small enough to build in the test, and
 * building it here documents exactly which fields the parser depends on.
 *
 * Dispatch is by MAGIC BYTES, never by the client-supplied MIME type — a caller
 * can label anything `audio/wav`.
 */

import { appendFileSync, closeSync, ftruncateSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { probeAudioDurationSeconds, probeAudioFileDurationSeconds } from '../audio-duration';

// ── fixture builders ────────────────────────────────────────────────────────

/** RIFF/WAVE, 16-bit PCM. `seconds` of silence at `sampleRate`/`channels`. */
function wav(seconds: number, sampleRate = 16000, channels = 1): Buffer {
  const bytesPerSample = 2;
  const byteRate = sampleRate * channels * bytesPerSample;
  const dataSize = Math.round(seconds * byteRate);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * bytesPerSample, 32); // block align
  header.writeUInt16LE(8 * bytesPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  // The parser reads the DECLARED data size, so the payload need not be present
  // in full — this keeps a 60-minute fixture from allocating 115 MB.
  return Buffer.concat([header, Buffer.alloc(Math.min(dataSize, 64))]);
}

/** fLaC + a STREAMINFO block carrying sampleRate and totalSamples. */
function flac(seconds: number, sampleRate = 44100): Buffer {
  const totalSamples = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(4 + 4 + 34);
  buf.write('fLaC', 0, 'ascii');
  buf.writeUInt8(0x80, 4); // last-metadata-block flag + type 0 (STREAMINFO)
  buf.writeUIntBE(34, 5, 3); // block length
  // STREAMINFO body starts at 8; the packed field runs from byte 18:
  //   sampleRate (20 bits) | channels-1 (3) | bitsPerSample-1 (5) | totalSamples (36)
  const packed = (BigInt(sampleRate) << BigInt(44)) | (BigInt(0) << BigInt(41)) | (BigInt(15) << BigInt(36)) | BigInt(totalSamples);
  buf.writeBigUInt64BE(packed, 8 + 10);
  return buf;
}

/** ISO-BMFF (`.m4a`/`.mp4`) with a version-0 `mvhd` inside `moov`. */
function mp4(seconds: number, timescale = 44100): Buffer {
  const mvhdBody = Buffer.alloc(100);
  mvhdBody.writeUInt8(0, 0); // version 0
  mvhdBody.writeUInt32BE(timescale, 12);
  mvhdBody.writeUInt32BE(Math.round(seconds * timescale), 16);
  const mvhd = Buffer.concat([sizedAtom('mvhd', mvhdBody)]);
  const moov = sizedAtom('moov', mvhd);
  const ftyp = sizedAtom('ftyp', Buffer.from('M4A isom', 'ascii'));
  return Buffer.concat([ftyp, moov]);
}

function sizedAtom(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, body]);
}

/** Ogg Opus: an OpusHead first page, then a final page whose granule is 48 kHz-based. */
function oggOpus(seconds: number): Buffer {
  const first = oggPage(Buffer.concat([Buffer.from('OpusHead', 'ascii'), Buffer.alloc(11)]), BigInt(0), 0x02);
  const last = oggPage(Buffer.alloc(8), BigInt(Math.round(seconds * 48000)), 0x04);
  return Buffer.concat([first, last]);
}

function oggPage(payload: Buffer, granule: bigint, headerType: number): Buffer {
  const segments = Math.ceil(payload.length / 255) || 1;
  const header = Buffer.alloc(27 + segments);
  header.write('OggS', 0, 'ascii');
  header.writeUInt8(0, 4); // stream structure version
  header.writeUInt8(headerType, 5);
  header.writeBigUInt64LE(granule, 6);
  header.writeUInt32LE(1, 14); // serial
  header.writeUInt8(segments, 26);
  let remaining = payload.length;
  for (let i = 0; i < segments; i += 1) {
    header.writeUInt8(Math.min(remaining, 255), 27 + i);
    remaining -= 255;
  }
  return Buffer.concat([header, payload]);
}

/** Matroska/WebM: Segment → Info → TimecodeScale + Duration (8-byte float). */
function webm(seconds: number, timecodeScale = 1_000_000): Buffer {
  const timecodeScaleEl = ebmlElement([0x2a, 0xd7, 0xb1], uintBytes(timecodeScale));
  const durationBody = Buffer.alloc(8);
  durationBody.writeDoubleBE((seconds * 1e9) / timecodeScale, 0);
  const durationEl = ebmlElement([0x44, 0x89], durationBody);
  const info = ebmlElement([0x15, 0x49, 0xa9, 0x66], Buffer.concat([timecodeScaleEl, durationEl]));
  const segment = ebmlElement([0x18, 0x53, 0x80, 0x67], info);
  const ebmlHeader = ebmlElement([0x1a, 0x45, 0xdf, 0xa3], Buffer.alloc(4));
  return Buffer.concat([ebmlHeader, segment]);
}

/** EBML element with an 8-byte (always-marked) size field — valid, if not compact. */
function ebmlElement(id: number[], body: Buffer): Buffer {
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(body.length) | (BigInt(1) << BigInt(56)), 0);
  return Buffer.concat([Buffer.from(id), size, body]);
}

function uintBytes(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value, 0);
  return out;
}

/** One MPEG-1 Layer III frame header: 128 kbps, 44100 Hz, no CRC, no padding. */
function mp3FrameHeader(): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt8(0xff, 0);
  header.writeUInt8(0xfb, 1); // MPEG-1, Layer III, no CRC
  header.writeUInt8(0x90, 2); // bitrate index 9 (128 kbps), sample-rate index 0 (44100)
  header.writeUInt8(0x00, 3);
  return header;
}

/** 144 × 128 000 / 44 100, no padding: the byte length of every frame {@link mp3Cbr} writes. */
const MP3_128K_FRAME_BYTES = 417;

/**
 * MPEG-1 Layer III CBR at 128 kbps / 44.1 kHz: a run of back-to-back frames (a header every
 * {@link MP3_128K_FRAME_BYTES}), the shape of a real CBR stream. TASK-1184 F-T2R2-1: the probe
 * only accepts a sync whose following frames line up, so a lone header is no longer a fixture.
 */
function mp3Cbr(seconds: number): Buffer {
  const frames = Math.max(1, Math.round((seconds * 128_000) / 8 / MP3_128K_FRAME_BYTES));
  const frame = Buffer.concat([mp3FrameHeader(), Buffer.alloc(MP3_128K_FRAME_BYTES - 4)]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

/** Deterministic pseudo-random bytes (xorshift32), so a failing seed can be replayed. */
function pseudoRandomBytes(length: number, seed: number): Buffer {
  const out = Buffer.alloc(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i += 1) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

// ── the contract ────────────────────────────────────────────────────────────

describe('probeAudioDurationSeconds', () => {
  it('reads WAV duration from the fmt byte-rate and the data chunk size', () => {
    expect(probeAudioDurationSeconds(wav(30))).toBeCloseTo(30, 3);
    expect(probeAudioDurationSeconds(wav(3600))).toBeCloseTo(3600, 3);
  });

  it('reads WAV duration for stereo / non-16 kHz captures', () => {
    expect(probeAudioDurationSeconds(wav(12.5, 48000, 2))).toBeCloseTo(12.5, 3);
  });

  it('reads FLAC duration from STREAMINFO totalSamples / sampleRate', () => {
    expect(probeAudioDurationSeconds(flac(61 * 60))).toBeCloseTo(61 * 60, 2);
  });

  it('reads MP4/M4A duration from the mvhd atom', () => {
    expect(probeAudioDurationSeconds(mp4(125))).toBeCloseTo(125, 2);
  });

  it('reads Ogg Opus duration from the final page granule position (48 kHz)', () => {
    expect(probeAudioDurationSeconds(oggOpus(42))).toBeCloseTo(42, 2);
  });

  it('reads WebM/Matroska duration from Info.Duration × TimecodeScale', () => {
    expect(probeAudioDurationSeconds(webm(75))).toBeCloseTo(75, 2);
  });

  it('estimates CBR MP3 duration from the frame header bitrate', () => {
    expect(probeAudioDurationSeconds(mp3Cbr(20))).toBeCloseTo(20, 1);
  });

  it('skips an ID3v2 tag before looking for the first MP3 frame', () => {
    const id3 = Buffer.alloc(10 + 500);
    id3.write('ID3', 0, 'ascii');
    id3.writeUInt8(3, 3); // version
    // synchsafe size = 500
    id3.writeUInt8(0, 6);
    id3.writeUInt8(0, 7);
    id3.writeUInt8(3, 8);
    id3.writeUInt8(0x74, 9);
    expect(probeAudioDurationSeconds(Buffer.concat([id3, mp3Cbr(10)]))).toBeCloseTo(10, 1);
  });

  it('dispatches on magic bytes, not on a caller-supplied MIME type', () => {
    // Labelled wav, actually flac — the FLAC duration must win.
    expect(probeAudioDurationSeconds(flac(90), 'audio/wav')).toBeCloseTo(90, 2);
  });

  it('returns null for a buffer whose container it cannot identify', () => {
    expect(probeAudioDurationSeconds(Buffer.from('not audio at all, just bytes'))).toBeNull();
  });

  it('returns null (never throws or hangs) on a truncated header', () => {
    expect(probeAudioDurationSeconds(wav(30).subarray(0, 20))).toBeNull();
    expect(probeAudioDurationSeconds(flac(30).subarray(0, 9))).toBeNull();
    expect(probeAudioDurationSeconds(mp4(30).subarray(0, 12))).toBeNull();
    expect(probeAudioDurationSeconds(webm(30).subarray(0, 10))).toBeNull();
    expect(probeAudioDurationSeconds(Buffer.alloc(0))).toBeNull();
  });

  it('returns null for a WAV whose declared byte rate is zero (undecidable)', () => {
    const broken = wav(30);
    broken.writeUInt32LE(0, 28); // byteRate
    broken.writeUInt32LE(0, 24); // sampleRate — no way to recompute it either
    expect(probeAudioDurationSeconds(broken)).toBeNull();
  });

  it('returns null for a WebM whose Duration element is absent (live/streamed capture)', () => {
    // MediaRecorder output frequently omits Duration; the caller must be able to
    // tell "unknown" apart from "zero".
    const timecodeScale = ebmlElement([0x2a, 0xd7, 0xb1], uintBytes(1_000_000));
    const info = ebmlElement([0x15, 0x49, 0xa9, 0x66], timecodeScale);
    const segment = ebmlElement([0x18, 0x53, 0x80, 0x67], info);
    const header = ebmlElement([0x1a, 0x45, 0xdf, 0xa3], Buffer.alloc(4));
    expect(probeAudioDurationSeconds(Buffer.concat([header, segment]))).toBeNull();
  });

  it('returns null rather than 0 for a zero-length recording', () => {
    // A 0-second file is not "under the limit" — it is a broken upload, and the
    // route must not treat it as a measured, acceptable duration.
    expect(probeAudioDurationSeconds(wav(0))).toBeNull();
  });
});

// ── file-backed probe (TASK-1184 F-T2R-2) ──────────────────────────────────
//
// The batch route now spools uploads to disk instead of holding them in a Buffer, so the probe
// gains a FILE entry point that reads only bounded windows. It must answer exactly what the
// Buffer probe answers for the same bytes: the duration ceiling is a security control, and a
// second parser that disagreed with the first would be a second, unreviewed policy.

/** Raw ADTS AAC: `frames` frames of `frameLength` bytes at 44.1 kHz (1024 samples each). */
function adts(frames: number, frameLength = 128): Buffer {
  const frame = Buffer.alloc(frameLength);
  frame.writeUInt8(0xff, 0);
  frame.writeUInt8(0xf1, 1); // MPEG-4, layer 00, no CRC
  frame.writeUInt8((1 << 6) | (4 << 2), 2); // AAC LC, sampling index 4 (44100)
  frame.writeUInt8(0x80 | ((frameLength >> 11) & 0x03), 3); // 2 channels + length bits 12-11
  frame.writeUInt8((frameLength >> 3) & 0xff, 4);
  frame.writeUInt8(((frameLength & 0x07) << 5) | 0x1f, 5);
  frame.writeUInt8(0xfc, 6);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

/** ISO-BMFF with the `moov` atom AFTER a large `mdat` (the common non-"faststart" layout). */
function mp4MoovAtEnd(seconds: number, mdatBytes: number, timescale = 44100): Buffer {
  const mvhdBody = Buffer.alloc(100);
  mvhdBody.writeUInt32BE(timescale, 12);
  mvhdBody.writeUInt32BE(Math.round(seconds * timescale), 16);
  const ftyp = sizedAtom('ftyp', Buffer.from('M4A isom', 'ascii'));
  const mdat = sizedAtom('mdat', Buffer.alloc(mdatBytes));
  // A sibling ahead of `mvhd` inside `moov`, so the child walk is exercised too.
  const moov = sizedAtom('moov', Buffer.concat([sizedAtom('udta', Buffer.alloc(40)), sizedAtom('mvhd', mvhdBody)]));
  return Buffer.concat([ftyp, mdat, moov]);
}

/** Ogg Opus with `fillerPages` mid-stream pages between the head and the final page. */
function oggOpusLong(seconds: number, fillerPages: number): Buffer {
  const first = oggPage(Buffer.concat([Buffer.from('OpusHead', 'ascii'), Buffer.alloc(11)]), BigInt(0), 0x02);
  const fill = Array.from({ length: fillerPages }, (_, i) => oggPage(Buffer.alloc(4000), BigInt(960 * (i + 1)), 0x00));
  const last = oggPage(Buffer.alloc(8), BigInt(Math.round(seconds * 48000)), 0x04);
  return Buffer.concat([first, ...fill, last]);
}

/** WAV with its full PCM payload present (so the file is larger than the probe's head window). */
function wavFull(seconds: number): Buffer {
  return Buffer.concat([wav(seconds).subarray(0, 44), Buffer.alloc(Math.round(seconds * 32000))]);
}

const probeDir = mkdtempSync(join(tmpdir(), 'audio-duration-probe-'));
afterAll(() => rmSync(probeDir, { recursive: true, force: true }));
let fixtureSeq = 0;

function onDisk(bytes: Buffer): string {
  fixtureSeq += 1;
  const path = join(probeDir, `f-${fixtureSeq}`);
  writeFileSync(path, bytes);
  return path;
}

/** Every fixture the Buffer contract above is pinned on, plus the large-file layouts. */
function parityFixtures(): Array<[string, Buffer]> {
  const id3 = Buffer.alloc(10 + 500);
  id3.write('ID3', 0, 'ascii');
  id3.writeUInt8(3, 3);
  id3.writeUInt8(3, 8);
  id3.writeUInt8(0x74, 9);
  const brokenWav = wav(30);
  brokenWav.writeUInt32LE(0, 28);
  brokenWav.writeUInt32LE(0, 24);
  const noDurationWebm = Buffer.concat([
    ebmlElement([0x1a, 0x45, 0xdf, 0xa3], Buffer.alloc(4)),
    ebmlElement([0x18, 0x53, 0x80, 0x67], ebmlElement([0x15, 0x49, 0xa9, 0x66], ebmlElement([0x2a, 0xd7, 0xb1], uintBytes(1_000_000)))),
  ]);
  return [
    ['wav 30 s', wav(30)],
    ['wav 3600 s (payload elided)', wav(3600)],
    ['wav stereo 48 kHz', wav(12.5, 48000, 2)],
    ['flac 61 min', flac(61 * 60)],
    ['flac labelled wav', flac(90)],
    ['mp4 moov-first', mp4(125)],
    ['ogg opus', oggOpus(42)],
    ['webm', webm(75)],
    ['mp3 cbr 20 s', mp3Cbr(20)],
    ['mp3 cbr behind id3', Buffer.concat([id3, mp3Cbr(10)])],
    ['garbage', Buffer.from('not audio at all, just bytes')],
    ['truncated wav', wav(30).subarray(0, 20)],
    ['truncated flac', flac(30).subarray(0, 9)],
    ['truncated mp4', mp4(30).subarray(0, 12)],
    ['truncated webm', webm(30).subarray(0, 10)],
    ['empty', Buffer.alloc(0)],
    ['wav zero byte rate', brokenWav],
    ['webm without Duration', noDurationWebm],
    ['wav 0 s', wav(0)],
    // Larger than the probe's default head window: these take the windowed paths.
    ['wav with full payload (1.9 MB)', wavFull(60)],
    ['mp3 cbr 120 s (1.9 MB)', mp3Cbr(120)],
    ['mp4 moov at end after a 3 MB mdat', mp4MoovAtEnd(125, 3 * 1024 * 1024)],
    ['ogg opus 3 MB', oggOpusLong(42, 800)],
    ['adts 2.5 MB', adts(20_000)],
    ['flac padded to 2 MB', Buffer.concat([flac(90), Buffer.alloc(2 * 1024 * 1024)])],
    ['webm padded to 2 MB', Buffer.concat([webm(75), Buffer.alloc(2 * 1024 * 1024)])],
  ];
}

// TASK-1184 F-T2R2-1 (lab E-17 T2-R2): 2 MiB of /dev/urandom labelled audio/wav was accepted as
// a CBR MP3 and queued as a job, because the MPEG fallback took the first 0xFF 0xE? pair in the
// first 64 KB as a frame. Random bytes contain one in almost every 64 KB, so 47 % of random
// 2 MiB buffers passed. A sync is now accepted only when the frames after it line up.
describe('MPEG fallback: random bytes are not audio (F-T2R2-1)', () => {
  it('rejects a lone MP3-looking frame header that no second frame follows', async () => {
    const bytes = Buffer.concat([mp3FrameHeader(), Buffer.alloc(2 * 1024 * 1024)]);
    expect(probeAudioDurationSeconds(bytes)).toBeNull();
    expect(await probeAudioFileDurationSeconds(onDisk(bytes))).toBeNull();
  });

  it('rejects every one of 400 pseudo-random 2 MiB buffers (Buffer and file probe)', async () => {
    let acceptedByBuffer = 0;
    let acceptedByFile = 0;
    for (let seed = 1; seed <= 400; seed += 1) {
      const bytes = pseudoRandomBytes(2 * 1024 * 1024, seed);
      if (probeAudioDurationSeconds(bytes) !== null) acceptedByBuffer += 1;
      if ((await probeAudioFileDurationSeconds(onDisk(bytes))) !== null) acceptedByFile += 1;
    }
    expect({ acceptedByBuffer, acceptedByFile }).toEqual({ acceptedByBuffer: 0, acceptedByFile: 0 });
  }, 120_000);

  it('still finds a real CBR stream that starts after leading padding', () => {
    const stream = mp3Cbr(30);
    expect(probeAudioDurationSeconds(Buffer.concat([Buffer.alloc(3000), stream]))).toBeCloseTo((stream.length * 8) / 128_000, 3);
  });
});

describe('probeAudioFileDurationSeconds — parity with the Buffer probe', () => {
  for (const [name, bytes] of parityFixtures()) {
    it(`answers what probeAudioDurationSeconds answers: ${name}`, async () => {
      const fromBuffer = probeAudioDurationSeconds(bytes);
      const fromFile = await probeAudioFileDurationSeconds(onDisk(bytes));
      if (fromBuffer === null) expect(fromFile).toBeNull();
      else expect(fromFile).toBeCloseTo(fromBuffer, 6);
    });
  }

  it('takes the windowed paths with a small head/tail window and still agrees', async () => {
    // Forces every format through its bounded-read path even for the small fixtures.
    const windows = { headWindowBytes: 256, tailWindowBytes: 256 };
    for (const [name, bytes] of parityFixtures()) {
      const fromBuffer = probeAudioDurationSeconds(bytes);
      const fromFile = await probeAudioFileDurationSeconds(onDisk(bytes), undefined, windows);
      if (fromBuffer === null) expect(fromFile, name).toBeNull();
      else expect(fromFile, name).toBeCloseTo(fromBuffer, 6);
    }
  });

  it('measures the real values on the large layouts (not merely "the same null")', async () => {
    expect(await probeAudioFileDurationSeconds(onDisk(mp4MoovAtEnd(125, 3 * 1024 * 1024)))).toBeCloseTo(125, 2);
    expect(await probeAudioFileDurationSeconds(onDisk(oggOpusLong(42, 800)))).toBeCloseTo(42, 2);
    expect(await probeAudioFileDurationSeconds(onDisk(adts(20_000)))).toBeCloseTo((20_000 * 1024) / 44100, 3);
    expect(await probeAudioFileDurationSeconds(onDisk(mp3Cbr(120)))).toBeCloseTo(120, 1);
    expect(await probeAudioFileDurationSeconds(onDisk(wavFull(60)))).toBeCloseTo(60, 3);
  });

  it('probes a 4 GiB sparse WAV from its header without reading the body', async () => {
    // A WAV header, then a hole: a probe that read the whole file would take seconds and 4 GiB.
    const path = onDisk(wav(30).subarray(0, 44));
    const fd = openSync(path, 'r+');
    ftruncateSync(fd, 4 * 1024 * 1024 * 1024);
    closeSync(fd);
    const started = Date.now();
    expect(await probeAudioFileDurationSeconds(path)).toBeCloseTo(30, 3);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('finds a moov atom at the end of a 4 GiB sparse MP4 by walking atom headers', async () => {
    const ftyp = sizedAtom('ftyp', Buffer.from('M4A isom', 'ascii'));
    const mdatSize = 4 * 1024 * 1024 * 1024;
    const mdatHeader = Buffer.alloc(16);
    mdatHeader.writeUInt32BE(1, 0); // 64-bit extended size
    mdatHeader.write('mdat', 4, 'ascii');
    mdatHeader.writeBigUInt64BE(BigInt(mdatSize), 8);
    const mvhdBody = Buffer.alloc(100);
    mvhdBody.writeUInt32BE(1000, 12);
    mvhdBody.writeUInt32BE(125_000, 16);
    const path = onDisk(Buffer.concat([ftyp, mdatHeader]));
    const fd = openSync(path, 'r+');
    ftruncateSync(fd, ftyp.length + mdatSize);
    closeSync(fd);
    appendFileSync(path, sizedAtom('moov', sizedAtom('mvhd', mvhdBody)));
    const started = Date.now();
    expect(await probeAudioFileDurationSeconds(path)).toBeCloseTo(125, 3);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('returns null (never throws) for a path that does not exist', async () => {
    await expect(probeAudioFileDurationSeconds(join(probeDir, 'missing'))).resolves.toBeNull();
  });
});
