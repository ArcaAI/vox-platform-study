/** BUG-103 — the three limits are live settings a platform admin edits on the Settings Registry screen. */
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';

describe.each([
  ['auth.impersonation.maxSessionMinutes', 480],
  ['consultation.state.pausedAutoStopMinutes', 60],
  ['consultation.state.recordingMaxMinutes', 240],
])('%s', (key, fallback) => {
  const descriptor = HOPE_SETTINGS_REGISTRY.get(key);

  it('is catalogued for platform admins only, with the agreed default', () => {
    expect(descriptor).toMatchObject({
      tier: 'global-kv',
      dataType: 'number',
      editableBy: 'GlobalSetting',
      globalOnly: true,
      maxScope: 'system',
      default: fallback,
    });
  });
});
