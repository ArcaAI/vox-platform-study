/**
 * TASK-1100 (OD-5, AC-14) — `captureGroupId` joins the closed PHI allow-list so a grouped
 * member session's `transcribe.stream` row can carry it. `micId` is a device label and is
 * deliberately NOT declared.
 */
import { describe, expect, it } from 'vitest';

import { USAGE_ATTRIBUTE_KEYS, validateUsageAttributes } from '../usage-attributes';

describe('usage-attributes — captureGroupId (TASK-1100)', () => {
  it('declares captureGroupId as a string attribute and not micId', () => {
    expect(USAGE_ATTRIBUTE_KEYS.captureGroupId).toBe('string');
    expect(Object.keys(USAGE_ATTRIBUTE_KEYS)).not.toContain('micId');
  });

  it('accepts a platform id and rejects prose', () => {
    expect(validateUsageAttributes({ captureGroupId: '0193a0b1-0000-7000-8000-00000000a0a0' })).toEqual([]);
    expect(validateUsageAttributes({ captureGroupId: 'left mic of Dr Lee' })).toHaveLength(1);
  });

  it('still rejects an undeclared micId', () => {
    expect(validateUsageAttributes({ micId: 'usb-left' })).toHaveLength(1);
  });
});
