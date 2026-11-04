/** Everything the driver keeps or prints from an error goes through here. */

const SECRET_PARAM = /\b(ticket|token|secret|password|api[_-]?key)=[^&\s]+/gi;
const BEARER = /\bBearer\s+\S+/gi;

let knownSecrets: readonly string[] = [];

/** Tell the scrubber the credential values of this run, so an echoed one is removed wherever it appears. */
export function registerSecrets(values: readonly (string | undefined)[]): void {
  knownSecrets = values.filter((value): value is string => Boolean(value));
}

export function scrub(text: string, secrets: readonly string[] = knownSecrets): string {
  let clean = text.replace(SECRET_PARAM, '$1=[redacted]').replace(BEARER, 'Bearer [redacted]');
  for (const secret of secrets) clean = clean.split(secret).join('[redacted]');
  return clean;
}
