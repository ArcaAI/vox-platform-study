/** Reading what a past streaming session left in its tenant's recordings bucket. No I/O here. */

/** The header STT writes: `wave.open` on 16-bit PCM, with `data` straight after `fmt `. */
export const WAV_HEADER_BYTES = 44;

/** Past this gap between raw and processed, the raw clock is the one the segments ran on (OD-5). */
const SIDE_MISMATCH_MS = 10_000;

const SESSION_OBJECT = /^(\d{4}\/\d{2}\/\d{2})\/streams\/([^/]+)\/(raw\/complete\.wav|processed\/complete\.wav|metadata\.json)$/;

export type RecordingSide = 'raw' | 'processed';

export interface StoredWav {
  key: string;
  size: number;
}

export interface StoredSession {
  sttSessionId: string;
  raw?: StoredWav;
  processed?: StoredWav;
  metadataKey?: string;
}

export interface WavFormat {
  sampleRate: number;
  channels: number;
  bytesPerSecond: number;
}

/** One session per id. A session that crossed midnight has a folder per day; the newest is the complete one. */
export function indexStoredSessions(objects: readonly { key: string; size: number }[]): Map<string, StoredSession> {
  const sessions = new Map<string, StoredSession & { day: string }>();
  const matches = objects
    .map((object) => ({ object, match: SESSION_OBJECT.exec(object.key) }))
    .filter((entry): entry is { object: { key: string; size: number }; match: RegExpExecArray } => entry.match !== null)
    .sort((a, b) => a.match[1].localeCompare(b.match[1]));

  for (const { object, match } of matches) {
    const [, day, sttSessionId, kind] = match;
    let session = sessions.get(sttSessionId);
    if (!session || session.day !== day) {
      session = { sttSessionId, day };
      sessions.set(sttSessionId, session);
    }
    if (kind === 'metadata.json') session.metadataKey = object.key;
    else if (kind.startsWith('raw/')) session.raw = { key: object.key, size: object.size };
    else session.processed = { key: object.key, size: object.size };
  }
  return new Map([...sessions].map(([id, { day: _day, ...session }]) => [id, session]));
}

export function parseWavHeader(header: Buffer): WavFormat | null {
  if (header.length < WAV_HEADER_BYTES) return null;
  if (header.toString('latin1', 0, 4) !== 'RIFF' || header.toString('latin1', 8, 12) !== 'WAVE') return null;
  if (header.toString('latin1', 12, 16) !== 'fmt ' || header.toString('latin1', 36, 40) !== 'data') return null;
  const channels = header.readUInt16LE(22);
  const sampleRate = header.readUInt32LE(24);
  const bytesPerSecond = header.readUInt32LE(28);
  if (channels === 0 || sampleRate === 0 || bytesPerSecond === 0) return null;
  return { sampleRate, channels, bytesPerSecond };
}

export function wavDurationMs(sizeBytes: number, format: WavFormat): number {
  return Math.round((Math.max(0, sizeBytes - WAV_HEADER_BYTES) / format.bytesPerSecond) * 1000);
}

/** Which stored side a part plays: processed as live does, unless the two have drifted apart. */
export function chooseStoredSide(durations: {
  rawMs: number | null;
  processedMs: number | null;
}): { primary: RecordingSide; mismatch: boolean } | null {
  const { rawMs, processedMs } = durations;
  if (rawMs === null && processedMs === null) return null;
  if (processedMs === null) return { primary: 'raw', mismatch: false };
  if (rawMs === null) return { primary: 'processed', mismatch: false };
  return Math.abs(rawMs - processedMs) > SIDE_MISMATCH_MS ? { primary: 'raw', mismatch: true } : { primary: 'processed', mismatch: false };
}

/** A canonical 16-bit mono header, for tests and fixtures. */
export function wavHeaderBytes(sampleRate: number): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write('RIFF', 0, 'latin1');
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  return header;
}
