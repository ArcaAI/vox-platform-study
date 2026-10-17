/**
 * TASK-1069 P-11 — `GET admin/settings/note-plan/parallel/suggestion`. The service owns the gate and
 * the arithmetic; the controller forwards an optional measured throughput, and only a complete pair.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { NoteParallelSuggestionService } from '@arcaai/applications';
import { API_KEY_FORBIDDEN } from '@arcaai/applications';
import { SettingsNoteParallelController } from '../settings-note-parallel.controller';

function controller() {
  const service = {
    suggest: vi.fn(async () => ({ current: { enabled: false, maxGroups: 3, maxConcurrentNotes: 0 }, recommended: null, nodes: [] })),
  };
  return { controller: new SettingsNoteParallelController(service as unknown as NoteParallelSuggestionService), service };
}

describe('SettingsNoteParallelController', () => {
  it('asks for the heuristic suggestion when no measurement is given', async () => {
    const { controller: c, service } = controller();
    await c.getSuggestion({});
    expect(service.suggest).toHaveBeenCalledWith(null);
  });

  it('forwards a complete measured pair', async () => {
    const { controller: c, service } = controller();
    await c.getSuggestion({ perStreamTokS: 55, aggregateTokS: 100 });
    expect(service.suggest).toHaveBeenCalledWith({ perStreamTokS: 55, aggregateTokS: 100 });
  });

  it('ignores half a measurement', async () => {
    const { controller: c, service } = controller();
    await c.getSuggestion({ perStreamTokS: 55 });
    expect(service.suggest).toHaveBeenCalledWith(null);
  });

  it('is never reachable with an API key', () => {
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, SettingsNoteParallelController)).toBe(true);
  });
});
