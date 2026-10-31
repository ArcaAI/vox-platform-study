/** BUG-412 (OD-1) — the bounded wait of a note request sent before its session final is governed config. */
import { describe, expect, it } from 'vitest';

import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  CONSULTATION_NOTE_REQUEST_FINAL_WAIT_DEFAULT_SECONDS,
  CONSULTATION_NOTE_REQUEST_FINAL_WAIT_KEY,
  resolveNoteRequestFinalWaitSeconds,
} from '../descriptors/consultation-note-request.descriptors';

describe('consultation.noteRequest.finalTranscriptWaitSeconds', () => {
  const descriptor = HOPE_SETTINGS_REGISTRY.get(CONSULTATION_NOTE_REQUEST_FINAL_WAIT_KEY);

  it('is registered: global-kv, tenant-editable, open-to-default, default 90 s', () => {
    expect(descriptor).toMatchObject({ tier: 'global-kv', maxScope: 'tenant', failMode: 'open-to-default', default: 90 });
    expect(descriptor?.globalOnly).toBeFalsy();
  });

  it('accepts whole seconds 15..900 and rejects anything else', () => {
    expect(descriptor?.validate?.(15)).toBeUndefined();
    expect(descriptor?.validate?.(900)).toBeUndefined();
    for (const bad of [14, 901, 30.5, '60', null]) expect(descriptor?.validate?.(bad)).toEqual(expect.any(String));
  });

  it('serves the default for an unusable value', () => {
    expect(resolveNoteRequestFinalWaitSeconds(120)).toBe(120);
    expect(resolveNoteRequestFinalWaitSeconds(undefined)).toBe(CONSULTATION_NOTE_REQUEST_FINAL_WAIT_DEFAULT_SECONDS);
    expect(resolveNoteRequestFinalWaitSeconds(5)).toBe(CONSULTATION_NOTE_REQUEST_FINAL_WAIT_DEFAULT_SECONDS);
  });
});
