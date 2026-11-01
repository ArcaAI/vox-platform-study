import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY,
  NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY,
  resolveNotificationRetentionDays,
} from '../descriptors/notifications.descriptors';

// TASK-1104 AC-12 / OD-4 — the clinician notification inbox's two settings, governed and resolved
// tenant → SYSTEM → code default like every other configuration.
describe('notifications.* descriptors (TASK-1104)', () => {
  it.each([
    [NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY, 'boolean', true],
    [NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY, 'number', 90],
  ])('%s is a tenant-overridable global-kv descriptor that fails open to its default', (key, dataType, def) => {
    const d = HOPE_SETTINGS_REGISTRY.get(key);
    expect(d).toBeDefined();
    expect(d!.tier).toBe('global-kv');
    expect(d!.maxScope).toBe('tenant');
    expect(d!.failMode).toBe('open-to-default');
    expect(d!.globalOnly).toBeFalsy();
    expect(d!.dataType).toBe(dataType);
    expect(d!.default).toBe(def);
  });

  it('keys are the ones the ticket names', () => {
    expect(NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY).toBe('notifications.consultationNote.enabled');
    expect(NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY).toBe('notifications.inbox.retentionDays');
  });

  it('retention is a whole number of days from 1 to 365', () => {
    const validate = HOPE_SETTINGS_REGISTRY.get(NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY)!.validate!;
    expect(validate(1)).toBeFalsy();
    expect(validate(365)).toBeFalsy();
    expect(validate(0)).toBeTruthy();
    expect(validate(366)).toBeTruthy();
    expect(validate(1.5)).toBeTruthy();
    expect(validate('90')).toBeTruthy();
  });

  it('an invalid or unresolved retention serves the 90-day default', () => {
    expect(resolveNotificationRetentionDays(30)).toBe(30);
    expect(resolveNotificationRetentionDays(undefined)).toBe(90);
    expect(resolveNotificationRetentionDays(0)).toBe(90);
    expect(resolveNotificationRetentionDays('7')).toBe(90);
  });
});
