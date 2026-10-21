/**
 * TASK-1079 r17 lane L (f) — the flush hands `applyTurn` who spoke each utterance (the client's declared
 * `speaker_label`), so a clinician's question is not narrated as the patient's. Nothing is invented for
 * a session whose utterances carry no speaker.
 */
import { describe, expect, it, vi } from 'vitest';
import { LiveDocumentationService } from '../live-documentation.service';

function serviceWith(parts: string[], speakers: Array<string | undefined>) {
  const args: unknown[] = new Array(34).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = { get: vi.fn(), set: vi.fn(), setex: vi.fn(), publish: vi.fn(), del: vi.fn(), exists: vi.fn() };
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  const session = {
    transcriptParts: parts,
    transcriptSegments: parts.map((text, i) => ({ text, isFinal: true, ...(speakers[i] ? { speaker: speakers[i] } : {}) })),
  };
  return (service as unknown as { speakerUtterances(session: unknown): { utterances?: unknown } }).speakerUtterances(session);
}

describe('speakerUtterances', () => {
  it('pairs every utterance with its declared speaker', () => {
    expect(serviceWith(['How long does it last?', 'Five minutes.'], ['Doctor', 'Patient'])).toEqual({
      utterances: [
        { text: 'How long does it last?', speaker: 'Doctor' },
        { text: 'Five minutes.', speaker: 'Patient' },
      ],
    });
  });

  it('keeps an unlabelled utterance beside labelled ones', () => {
    expect(serviceWith(['Hello', 'Hi'], ['Doctor', undefined])).toEqual({
      utterances: [{ text: 'Hello', speaker: 'Doctor' }, { text: 'Hi' }],
    });
  });

  it('answers nothing when no utterance carries a speaker', () => {
    expect(serviceWith(['Hello', 'Hi'], [undefined, undefined])).toEqual({});
  });
});
