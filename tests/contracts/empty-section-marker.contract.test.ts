/**
 * TASK-1079 P1 (owner-approved) — ONE answer to "what goes under a heading with nothing recorded".
 *
 * Before: platform rule 4 said "leave it out", the finalizer prompt said "exactly the line `Not
 * discussed`", and the note-plan section schema REQUIRED every key — three answers, and the literal
 * marker was the only one the schema allowed. Now all of them name the SAME marker, pinned once in
 * `compose-messages.fixture.json#platformRules.emptySectionMarker`:
 *
 * - platform rule 4 (`platform-rules.ts`, Python mirror `compose_messages.py`);
 * - the finalizer seed prompt (`CASENOTE_FINALIZATION_SYSTEM_PROMPT`);
 * - the code-owned plan directive (`NOTE_CONTENT_RULE`);
 * - the harness section schema (`executor.section_response_format`) — the Python half,
 *   `apps/harness/src/harness/tests/unit/note_plan/test_empty_section_marker_parity_task1079.py`.
 *
 * Modules are imported from SOURCE by path: the repo root has no dependency on these packages.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
/* eslint-disable @typescript-eslint/no-explicit-any */
const rules: any = await import(/* @vite-ignore */ path.join(ROOT, 'packages/workflow-contract/src/platform-rules.ts'));
const seed: any = await import(/* @vite-ignore */ path.join(ROOT, 'packages/database/src/prisma/db_main/seed/25-agents.ts'));
const composer: any = await import(
  /* @vite-ignore */ path.join(ROOT, 'packages/applications/src/services/consultation/note-composition/note-input-composer.service.ts')
);

const fixture = JSON.parse(readFileSync(path.join(__dirname, 'compose-messages.fixture.json'), 'utf-8')) as {
  platformRules: { version: string; text: string; emptySectionMarker: string };
};
const MARKER = fixture.platformRules.emptySectionMarker;

describe('TASK-1079 P1 — the empty-section marker is one contract', () => {
  it('the fixture pins "Not discussed", and the TypeScript constant mirrors it', () => {
    expect(MARKER).toBe('Not discussed');
    expect(rules.EMPTY_SECTION_MARKER).toBe(MARKER);
  });

  it('platform rule 4 names the marker instead of "leave it out"', () => {
    const rule4 = (rules.platformRules() as string).split('\n').find((line) => line.startsWith('4. '));
    expect(rule4).toContain(`write only \`${MARKER}\` under it`);
    expect(rule4).not.toContain('leave it out rather than');
    expect(rules.platformRules()).toBe(fixture.platformRules.text);
    expect(rules.PLATFORM_RULES_VERSION).toBe('2');
  });

  it('the finalizer seed prompt names the same marker', () => {
    expect(seed.CASENOTE_FINALIZATION_SYSTEM_PROMPT).toContain(`gets exactly the line \`${MARKER}\``);
  });

  it('the code-owned plan directive names the same marker', () => {
    expect(composer.NOTE_CONTENT_RULE).toContain(`write "${MARKER}" only when`);
  });
});
