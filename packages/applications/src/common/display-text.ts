/**
 * TASK-1115 / TASK-1100 (W3 review) — the ONE character rule for short human-facing text that the
 * platform stores and later DISPLAYS: a clinician's name parts and the speaker-role display labels.
 *
 * Both are rendered in the admin console, the consultation response and the clinical note, so an
 * invisible or re-ordering character is a display-spoofing vector: two different stored values that
 * look identical, or a value that reads differently from what it is.
 *
 * DENY approach, so real names in any script keep working:
 *  · control  — `\p{Cc}` (C0, DEL, C1) and the line / paragraph separators `\p{Zl}` / `\p{Zp}`;
 *    checked on the RAW value, before whitespace is collapsed (a newline is refused, never turned
 *    into a space);
 *  · invisible — every `\p{Cf}` format character EXCEPT U+200C ZWNJ and U+200D ZWJ (owner decision
 *    2026-11-01: Malayalam chillu letters, Indic conjunct control and Persian names need them), and
 *    the invisibles that are not `Cf`: the tag block U+E0000–E007F, the Hangul fillers U+115F /
 *    U+1160 / U+3164 / U+FFA0, U+2800 BRAILLE PATTERN BLANK, the variation selectors U+FE00–FE0F
 *    and U+E0100–E01EF, the Mongolian free variation selectors U+180B–180D / U+180F, U+034F CGJ,
 *    and lone surrogates (`\p{Cs}`);
 *  · after NFC normalisation, whitespace collapse and trim, at least one VISIBLE character
 *    (`\p{L}` or `\p{N}`) must remain — a value of only ZWJ, spaces or punctuation is refused.
 *
 * The caller owns the message; the problem codes never carry the value (it may be personal data).
 */

const DISPLAY_TEXT_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

// Built from a raw string so every code point stays a readable `\u` escape (a regex literal gets
// its escapes rewritten into the invisible characters themselves by the formatter).
const DISPLAY_TEXT_INVISIBLE = new RegExp(
  String.raw`(?![\u200c\u200d])[\p{Cf}\p{Cs}\u034f\u115f\u1160\u180b-\u180d\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]`,
  'u',
);

const DISPLAY_TEXT_VISIBLE = /[\p{L}\p{N}]/u;

/** Markup delimiters — refused where a value may be rendered into HTML-ish surfaces (labels). */
const DISPLAY_TEXT_MARKUP = /[<>]/;

export type DisplayTextProblem = 'control' | 'invisible' | 'markup' | 'blank' | 'no-visible';

/** Narrow with `'problem' in result` (this package compiles without `strictNullChecks`, so a boolean discriminant does not narrow). */
export type DisplayTextResult = { value: string } | { problem: DisplayTextProblem };

/**
 * Normalise (NFC, collapse whitespace, trim) and check one display-text value. Length bounds are the
 * caller's: they differ per field and are measured on the returned value.
 */
export function normaliseDisplayText(raw: string, options: { refuseMarkup?: boolean } = {}): DisplayTextResult {
  if (DISPLAY_TEXT_CONTROL.test(raw)) return { problem: 'control' };

  const nfc = raw.normalize('NFC');
  if (DISPLAY_TEXT_INVISIBLE.test(nfc)) return { problem: 'invisible' };
  if (options.refuseMarkup && DISPLAY_TEXT_MARKUP.test(nfc)) return { problem: 'markup' };

  const value = nfc.replace(/\s+/g, ' ').trim();
  if (value.length === 0) return { problem: 'blank' };
  if (!DISPLAY_TEXT_VISIBLE.test(value)) return { problem: 'no-visible' };
  return { value };
}
