/**
 * The scale a body-temperature value is on, read from the value: `°C` for 25–45, `°F` for 77–113,
 * `null` for anything else (printed without a unit rather than with a wrong one).
 *
 * A copy of the gateway's `temperatureUnitOf` (`@arcaai/applications`, client-clinical-context),
 * which the console cannot import; a parity test there pins the two together. An EMR that records
 * Fahrenheit without a unit sends `97.8`, and a bare number reads as °C to anyone who expects it.
 */
export function temperatureUnitOf(value: number): '°C' | '°F' | null {
  if (!Number.isFinite(value)) return null;
  if (value >= 25 && value <= 45) return '°C';
  if (value >= 77 && value <= 113) return '°F';
  return null;
}
