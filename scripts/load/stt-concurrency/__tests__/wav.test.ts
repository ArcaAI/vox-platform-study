import { describe, expect, it } from 'vitest';
import { frameDueMs, parseWav, planSessionFrames, sliceFrames } from '../wav';

function chunk(id: string, body: Uint8Array): Uint8Array {
  const pad = body.length % 2;
  const out = new Uint8Array(8 + body.length + pad);
  out.set(new TextEncoder().encode(id), 0);
  new DataView(out.buffer).setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
}

function fmt(format: number, channels: number, rate: number, bits: number): Uint8Array {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setUint16(0, format, true);
  view.setUint16(2, channels, true);
  view.setUint32(4, rate, true);
  view.setUint32(8, (rate * channels * bits) / 8, true);
  view.setUint16(12, (channels * bits) / 8, true);
  view.setUint16(14, bits, true);
  return out;
}

function wav(chunks: Uint8Array[]): Uint8Array {
  const size = 12 + chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(size);
  const encoder = new TextEncoder();
  out.set(encoder.encode('RIFF'), 0);
  new DataView(out.buffer).setUint32(4, size - 8, true);
  out.set(encoder.encode('WAVE'), 8);
  let at = 12;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

describe('parseWav', () => {
  it('walks past chunks that precede the data, padded or not', () => {
    const pcm = new Uint8Array(3200).fill(7);
    const parsed = parseWav(wav([chunk('LIST', new Uint8Array(5)), chunk('fmt ', fmt(1, 1, 16000, 16)), chunk('data', pcm)]));
    expect(parsed.sampleRate).toBe(16000);
    expect(parsed.channels).toBe(1);
    expect(parsed.pcm.length).toBe(3200);
    expect(parsed.pcm[0]).toBe(7);
    expect(parsed.durationSec).toBeCloseTo(0.1);
  });

  it.each([
    ['stereo', fmt(1, 2, 16000, 16)],
    ['the wrong rate', fmt(1, 1, 8000, 16)],
    ['the wrong depth', fmt(1, 1, 16000, 8)],
    ['float samples', fmt(3, 1, 16000, 16)],
  ])('refuses %s rather than replaying it at the wrong speed', (_label, format) => {
    expect(() => parseWav(wav([chunk('fmt ', format), chunk('data', new Uint8Array(64))]))).toThrow(/16 kHz mono PCM16/);
  });

  it('refuses a file that is not a WAV, and one with no data chunk', () => {
    expect(() => parseWav(new Uint8Array(64))).toThrow(/not a RIFF\/WAVE/);
    expect(() => parseWav(wav([chunk('fmt ', fmt(1, 1, 16000, 16))]))).toThrow(/no data chunk/);
  });
});

describe('real-time pacing', () => {
  it('cuts PCM into whole frames of frameMs and leaves out a short tail', () => {
    const frames = sliceFrames(new Uint8Array(2560 * 3 + 100), 80);
    expect(frames.map((f) => f.length)).toEqual([2560, 2560, 2560]);
  });

  it('makes a frame due when its last sample has been spoken, so the replay runs at real time', () => {
    expect(frameDueMs(0, 80)).toBe(80);
    expect(frameDueMs(1, 80)).toBe(160);
    // 10 minutes of 80 ms frames: the last frame leaves at exactly 10 minutes.
    expect(frameDueMs(7499, 80)).toBe(600_000);
  });
});

describe('planSessionFrames', () => {
  const library = (tag: number, count: number) => Array.from({ length: count }, () => new Uint8Array([tag]));

  it('fills the duration by continuing into the next file and truncates at the duration', () => {
    const plan = planSessionFrames([library(1, 2), library(2, 2)], 0, 0.4, 80);
    expect(plan.map((f) => f[0])).toEqual([1, 1, 2, 2, 1]);
  });

  it('starts each session on a different file, so sessions are not reading the same words', () => {
    const libraries = [library(1, 10), library(2, 10), library(3, 10)];
    expect(planSessionFrames(libraries, 0, 0.08, 80)[0]?.[0]).toBe(1);
    expect(planSessionFrames(libraries, 1, 0.08, 80)[0]?.[0]).toBe(2);
    expect(planSessionFrames(libraries, 4, 0.08, 80)[0]?.[0]).toBe(2);
  });

  it('refuses an empty library instead of looping forever', () => {
    expect(() => planSessionFrames([[]], 0, 1, 80)).toThrow(/no frames/);
  });
});
