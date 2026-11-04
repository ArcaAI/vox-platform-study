/** WAV reading and real-time frame planning. Pure: no I/O and no clock. */

export const SAMPLE_RATE_HZ = 16_000;
const BYTES_PER_SAMPLE = 2;
const WAVE_FORMAT_PCM = 1;

export interface Pcm16Wav {
  sampleRate: number;
  channels: number;
  pcm: Uint8Array;
  durationSec: number;
}

function fourCc(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + 4));
}

/** Read a RIFF/WAVE file. Anything but 16 kHz mono PCM16 is refused: replaying it would not be real time. */
export function parseWav(bytes: Uint8Array): Pcm16Wav {
  if (bytes.length < 12 || fourCc(bytes, 0) !== 'RIFF' || fourCc(bytes, 8) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format: { tag: number; channels: number; rate: number; bits: number } | undefined;
  let pcm: Uint8Array | undefined;
  let at = 12;
  while (at + 8 <= bytes.length && !pcm) {
    const id = fourCc(bytes, at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      format = {
        tag: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      pcm = bytes.subarray(body, Math.min(body + size, bytes.length));
    }
    at = body + size + (size % 2);
  }
  if (!format) throw new Error('no fmt chunk');
  if (format.tag !== WAVE_FORMAT_PCM || format.channels !== 1 || format.rate !== SAMPLE_RATE_HZ || format.bits !== BYTES_PER_SAMPLE * 8) {
    throw new Error(`need 16 kHz mono PCM16, got format ${format.tag}, ${format.channels} ch, ${format.rate} Hz, ${format.bits} bit`);
  }
  if (!pcm) throw new Error('no data chunk');
  return {
    sampleRate: format.rate,
    channels: format.channels,
    pcm,
    durationSec: pcm.length / (SAMPLE_RATE_HZ * BYTES_PER_SAMPLE),
  };
}

/** Whole frames of `frameMs`, as views over `pcm`. A tail shorter than one frame is left out. */
export function sliceFrames(pcm: Uint8Array, frameMs: number): Uint8Array[] {
  const frameBytes = (SAMPLE_RATE_HZ * BYTES_PER_SAMPLE * frameMs) / 1000;
  if (!Number.isInteger(frameBytes) || frameBytes <= 0) throw new Error(`frameMs ${frameMs} is not a whole number of bytes`);
  const frames: Uint8Array[] = [];
  for (let at = 0; at + frameBytes <= pcm.length; at += frameBytes) frames.push(pcm.subarray(at, at + frameBytes));
  return frames;
}

/**
 * Milliseconds after the stream starts at which frame `index` is due. A frame leaves once its last sample has
 * been spoken, as it would from a microphone, so frame 0 waits one frame.
 */
export function frameDueMs(index: number, frameMs: number): number {
  return (index + 1) * frameMs;
}

/**
 * The frames one session sends: `durationSec` of audio, starting on a file chosen by the session index and
 * running on through the next files, wrapping as needed. Frames are shared views, so N sessions do not copy audio.
 */
export function planSessionFrames(
  libraries: readonly (readonly Uint8Array[])[],
  sessionIndex: number,
  durationSec: number,
  frameMs: number,
): Uint8Array[] {
  if (!libraries.some((frames) => frames.length > 0)) throw new Error('the audio library has no frames');
  const total = Math.ceil((durationSec * 1000) / frameMs);
  const plan: Uint8Array[] = [];
  for (let file = sessionIndex; plan.length < total; file += 1) {
    const frames = libraries[file % libraries.length] ?? [];
    for (const frame of frames) {
      if (plan.length === total) break;
      plan.push(frame);
    }
  }
  return plan;
}
