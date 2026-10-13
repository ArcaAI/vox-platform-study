/**
 * The admin console prints a structured vitals temperature with the unit its value implies. The
 * console cannot import this package, so it carries a copy of `temperatureUnitOf`; this pins the
 * copy to the gateway's rule.
 */
import { describe, expect, it } from 'vitest';
import { temperatureUnitOf as consoleTemperatureUnitOf } from '../../../../../../../apps/admin-console/src/features/consultations/components/activity/temperature-unit';
import { temperatureUnitOf } from '../client-clinical-context';

describe('console temperatureUnitOf parity', () => {
  it.each([-1, 0, 24.9, 25, 36.6, 37.2, 45, 45.1, 76.9, 77, 97.8, 98.6, 113, 113.1, 200, Number.NaN, Number.POSITIVE_INFINITY])('%s', (value) => {
    expect(consoleTemperatureUnitOf(value)).toBe(temperatureUnitOf(value));
  });
});
