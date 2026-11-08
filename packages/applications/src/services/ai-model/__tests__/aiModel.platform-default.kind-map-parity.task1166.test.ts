/**
 * TASK-1166 OD-16 — the routing key → kind map has ONE declared copy (`@arcaai/database`, re-exported
 * by `@arcaai/domains`). The application-layer `AI_TASK_KIND_BY_TASK_KEY` must classify every key the
 * same way, or the derived `isPlatformDefaultFor` and the routing service would disagree on a kind.
 */
import { describe, expect, it } from 'vitest';
import { AI_TASK_KIND_BY_ROUTING_TASK_KEY, PLATFORM_DEFAULT_TASK_KEY_BY_KIND } from '@arcaai/domains';
import { AI_TASK_KIND_BY_TASK_KEY } from '../../ai-routing-policy/constants';

describe('routing task key → kind: one map', () => {
  it('equals the routing service’s AI_TASK_KIND_BY_TASK_KEY, key for key', () => {
    expect({ ...AI_TASK_KIND_BY_ROUTING_TASK_KEY }).toEqual({ ...AI_TASK_KIND_BY_TASK_KEY });
  });

  it('maps every platform-default election key back to the kind it elects', () => {
    for (const [kind, key] of Object.entries(PLATFORM_DEFAULT_TASK_KEY_BY_KIND)) {
      expect(AI_TASK_KIND_BY_ROUTING_TASK_KEY[key as string]).toBe(kind);
    }
  });
});
