/**
 * Field-name redaction for gateway responses (TASK-1187 OD-4a).
 *
 * A tool result goes into the agent's context and from there into transcripts
 * and logs, so a secret the gateway returns (an issued key, a rotated client
 * secret, a temporary password, a presigned URL) must not reach it. PHI
 * redaction is a separate, later concern.
 */

export const REDACTED = '[redacted]';

/** A name is secret when its normalised form (lower case, letters and digits only) contains one of these. */
const SECRET_WORDS = /secret|token|password|passwd|apikey|privatekey|signingkey|credential|authorization|rawkey/;

/** Normalised suffixes that name metadata about a secret, never the secret itself. */
const HARMLESS_SUFFIXES = ['type', 'count', 'scopes', 'prefix', 'expiresat', 'expiresin'];

/** Query params that carry a presigned URL's signature or credential. */
const SIGNATURE_PARAMS =
  /([?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|signature|sig|token|access_token)=)[^&#"\s]*/gi;

/** `name=` or `name:` outside JSON, as in an error page or a log line. */
const PLAIN_KEY = /([A-Za-z0-9_-]+)(\s*[=:]\s*)/g;
/** The value after a plain key; an auth scheme word takes the credential after it too. */
const PLAIN_VALUE = /(?:(?:bearer|basic)\s+)?[^\s&,;"'<>]+/iy;

export function isSecretKey(key: string): boolean {
  const normalised = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!SECRET_WORDS.test(normalised)) return false;
  return !HARMLESS_SUFFIXES.some((suffix) => normalised.endsWith(suffix));
}

function redactString(value: string): string {
  return value.replace(SIGNATURE_PARAMS, `$1${REDACTED}`);
}

/**
 * Replace the value of every secret-named field with `[redacted]`, at any
 * depth. Booleans, numbers and nulls are kept: `hasSecret: true` is not a
 * secret. Signature params are stripped from every string.
 */
export function redact(value: unknown): unknown {
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (typeof value !== 'object' || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const secretValue = typeof item === 'string' || (typeof item === 'object' && item !== null);
    out[key] = isSecretKey(key) && secretValue ? REDACTED : redact(item);
  }
  return out;
}

/** Index just past the JSON string that opens at `start`, or the text length if it is cut off. */
function endOfString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const char = text[i];
    if (char === '\\') i += 2;
    else if (char === '"') return i + 1;
    else i += 1;
  }
  return text.length;
}

/** Index just past the balanced object or array that opens at `start`, or the text length. */
function endOfContainer(text: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const char = text[i];
    if (char === '"') {
      i = endOfString(text, i);
      continue;
    }
    if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return text.length;
}

function skipSpace(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? '')) i += 1;
  return i;
}

/**
 * Walk JSON-shaped text with a tokenizer. A string followed by `:` is a key;
 * when the key is secret-named, its string, object or array value is replaced
 * up to its end, or to the end of the text when the value was cut off.
 */
function redactJsonText(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '"') {
      out += text[i];
      i += 1;
      continue;
    }
    const keyEnd = endOfString(text, i);
    const token = text.slice(i, keyEnd);
    out += token;
    i = keyEnd;
    const colon = skipSpace(text, i);
    if (text[colon] !== ':' || !isSecretKey(token.slice(1, -1))) continue;
    const valueStart = skipSpace(text, colon + 1);
    const opener = text[valueStart];
    let valueEnd: number;
    if (opener === '"') valueEnd = endOfString(text, valueStart);
    else if (opener === '{' || opener === '[') valueEnd = endOfContainer(text, valueStart);
    else continue; // number, boolean, null, or nothing yet: not a secret value
    out += `${text.slice(i, valueStart)}"${REDACTED}"`;
    i = valueEnd;
  }
  return out;
}

/**
 * Redaction of text that could not be parsed as a whole: a response cut at
 * the streaming cap, or a non-JSON body. JSON fields are blanked by the
 * tokenizer, then `name=value` pairs and presigned URL signatures.
 */
export function redactText(text: string): string {
  return redactString(redactPlainText(redactJsonText(text)));
}

function redactPlainText(text: string): string {
  let out = '';
  let last = 0;
  PLAIN_KEY.lastIndex = 0;
  for (let match = PLAIN_KEY.exec(text); match; match = PLAIN_KEY.exec(text)) {
    if (!isSecretKey(match[1] ?? '')) continue;
    PLAIN_VALUE.lastIndex = PLAIN_KEY.lastIndex;
    const value = PLAIN_VALUE.exec(text);
    if (!value) continue;
    out += `${text.slice(last, PLAIN_KEY.lastIndex)}${REDACTED}`;
    last = PLAIN_KEY.lastIndex + value[0].length;
    PLAIN_KEY.lastIndex = last;
  }
  return out + text.slice(last);
}
