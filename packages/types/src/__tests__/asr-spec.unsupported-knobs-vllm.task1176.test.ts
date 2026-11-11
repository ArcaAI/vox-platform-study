import { describe, expect, it } from 'vitest';
import { UNSUPPORTED_DECODE_KNOBS, isUnsupportedDecodeKnob } from '../asr-spec.js';

/**
 * TASK-1176 — the vLLM engine (`libraryName: "vllm"`) has no decode field for most knobs.
 * Its HTTP route takes `model`, `language`, `prompt`, `temperature`, `response_format` and
 * decodes greedily; it returns no word timings.
 */
describe('TASK-1176 — UNSUPPORTED_DECODE_KNOBS.vllm', () => {
  it.each(['beamSize', 'wordTimestamps', 'compressionRatioThreshold', 'noRepeatNgramSize', 'conditionOnPrevTokens', 'entropyThreshold', 'singleSegment', 'suppressBlank', 'suppressNonSpeechTokens', 'audioCtx'])(
    'declares %s unsupported',
    (knob) => {
      expect(isUnsupportedDecodeKnob('vllm', knob)).toBe(true);
    },
  );

  it('resolves a dotted per-pass path to its knob', () => {
    expect(isUnsupportedDecodeKnob('vllm', 'final.beamSize')).toBe(true);
    expect(isUnsupportedDecodeKnob('vllm', 'partial.singleSegment')).toBe(true);
  });

  it.each(['temperature', 'initialPrompt', 'prevTextContextWords', 'maxTokens'])('does not declare %s (route field or merely unwired)', (knob) => {
    expect(isUnsupportedDecodeKnob('vllm', knob)).toBe(false);
  });

  it('leaves every other engine list unchanged', () => {
    const { vllm: _vllm, ...others } = UNSUPPORTED_DECODE_KNOBS;
    expect(others).toEqual({
      'whisper.cpp': ['beamSize', 'compressionRatioThreshold', 'noRepeatNgramSize', 'conditionOnPrevTokens'],
      'faster-whisper': ['entropyThreshold', 'singleSegment', 'suppressBlank', 'suppressNonSpeechTokens', 'maxTokens', 'audioCtx'],
      'azure-speech': ['initialPrompt', 'prevTextContextWords', 'audioCtx', 'singleSegment', 'maxTokens'],
      'azure-foundry': ['initialPrompt', 'prevTextContextWords', 'audioCtx', 'singleSegment', 'maxTokens'],
      sarvam: ['initialPrompt', 'prevTextContextWords', 'wordTimestamps', 'audioCtx', 'singleSegment', 'maxTokens'],
      openai: ['initialPrompt', 'prevTextContextWords', 'wordTimestamps', 'audioCtx', 'singleSegment', 'maxTokens'],
    });
  });
});
