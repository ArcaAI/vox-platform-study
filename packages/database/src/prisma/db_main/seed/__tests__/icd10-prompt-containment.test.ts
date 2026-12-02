import { describe, expect, it } from 'vitest';

import {
  CUSTOMER_PROMPT_TEMPLATES,
  CUSTOMER_PROMPT_VERSIONS,
  DEFAULT_PROMPT_TEMPLATES,
  DEFAULT_PROMPT_VERSIONS,
  EXTRA_PROMPT_VERSIONS,
  SOAP_OUTPUT_SCHEMA,
} from '../07-prompt-template';
import { ARCAAI_CLINICAL_TEMPLATES, ARCAAI_CLINICAL_VERSIONS } from '../07b-arcaai-clinical-templates';

/**
 * golden test — register invariants INV-065/066/071/231/233/373/432/449
 * (`docs/architecture/agentic-workflow-platform/design.md`, `01-invariant-register.md`,
 * category `terminology`): no seeded prompt may instruct the model to
 * free-write an ICD-10 diagnosis code. Verification, not the prompt, is the
 * only sanctioned source of a code — "the clinician stated it" is model-
 * asserted transcription fidelity, not a tool-verified match, so it does not
 * satisfy the invariant either.
 *
 * The containment bar is a blanket substring ban: no seeded `content` string
 * (nor a JSON-schema field description) may contain "ICD-10" anywhere, live
 * or historical, full stop — not "only if verified", not "only in a negated
 * sentence". A negated instruction ("do not write an ICD-10 code") still
 * names the code system to the model; the fix text throughout this ticket
 * says "a diagnostic code" instead, precisely so the term never appears at
 * all.
 *
 * ONE deliberate, documented exception is allow-listed below: the
 * `EXTRA_PROMPT_VERSIONS` row for SOAP_SUMMARY versionNumber 3 (id …0102) is a
 * preserved historical snapshot of what version 3 actually said when it was
 * served — mutating it would falsify the history log (the fix ships as a new
 * versionNumber 4 row instead).
 *
 * The ArcaAI clinical library has no exception: since TASK-1106 it carries one
 * version per template, and that version is clean.
 *
 * No other row is ever exempted.
 */

// The one deliberate, documented exception (see module comment above).
// Every other content string, live or historical, must be clean.
const HISTORICAL_SNAPSHOT_EXCEPTIONS = new Set<string>([
  '72000000-0000-0000-0000-000000000102', // SOAP_SUMMARY versionNumber 3 — pre-fix snapshot, preserved verbatim
]);

const ICD10_PATTERN = /ICD-?10/i;

interface Violation {
  source: string;
  id: string;
  field: string;
  excerpt: string;
}

const findIcd10 = (source: string, id: string, field: string, value: string | null | undefined, violations: Violation[]) => {
  if (!value) return;
  const match = ICD10_PATTERN.exec(value);
  if (match) {
    const start = Math.max(0, match.index - 40);
    const end = Math.min(value.length, match.index + match[0].length + 40);
    violations.push({ source, id, field, excerpt: value.slice(start, end) });
  }
};

describe('ICD-10 prompt containment ', () => {
  it('never instructs the model to free-write an ICD-10 code, in any seeded prompt, live or historical', () => {
    const violations: Violation[] = [];

    // Base catalog — live template content.
    for (const template of DEFAULT_PROMPT_TEMPLATES) {
      findIcd10('DEFAULT_PROMPT_TEMPLATES', template.id, 'content', template.content, violations);
    }
    for (const template of CUSTOMER_PROMPT_TEMPLATES) {
      findIcd10('CUSTOMER_PROMPT_TEMPLATES', template.id, 'content', template.content, violations);
    }

    // Base catalog — every historical PromptVersion snapshot (excluding the
    // one documented exception).
    for (const version of DEFAULT_PROMPT_VERSIONS) {
      findIcd10('DEFAULT_PROMPT_VERSIONS', version.id, 'content', version.content, violations);
    }
    for (const version of EXTRA_PROMPT_VERSIONS) {
      if (HISTORICAL_SNAPSHOT_EXCEPTIONS.has(version.id)) continue;
      findIcd10('EXTRA_PROMPT_VERSIONS', version.id, 'content', version.content, violations);
    }
    for (const version of CUSTOMER_PROMPT_VERSIONS) {
      findIcd10('CUSTOMER_PROMPT_VERSIONS', version.id, 'content', version.content, violations);
    }

    // Structured-output JSON-schema field descriptions (SOAP).
    for (const [field, schema] of Object.entries(SOAP_OUTPUT_SCHEMA.properties)) {
      findIcd10('SOAP_OUTPUT_SCHEMA', 'assessment-schema', `properties.${field}.description`, schema.description, violations);
    }

    // ArcaAI clinical library — live templates + the seeded version.
    for (const template of ARCAAI_CLINICAL_TEMPLATES) {
      findIcd10('ARCAAI_CLINICAL_TEMPLATES', template.id, 'content', template.content, violations);
    }
    for (const version of ARCAAI_CLINICAL_VERSIONS) {
      findIcd10('ARCAAI_CLINICAL_VERSIONS', `${version.promptTemplateId}@v${version.versionNumber}`, 'content', version.content, violations);
    }

    if (violations.length > 0) {
      const report = violations.map((v, i) => `${i + 1}. [${v.source}] id=${v.id} field=${v.field}\n   …${v.excerpt}…`).join('\n');
      // eslint-disable-next-line no-console
      console.error(`ICD-10 prompt-containment violations (${violations.length}):\n${report}`);
    }

    expect(violations).toEqual([]);
  });

  it('documents exactly one historical-snapshot exception, and it still contains the pre-fix ICD-10 clause', () => {
    const exempted = EXTRA_PROMPT_VERSIONS.filter((v) => HISTORICAL_SNAPSHOT_EXCEPTIONS.has(v.id));
    expect(exempted).toHaveLength(1);
    expect(exempted[0]?.content).toMatch(ICD10_PATTERN);
  });
});
