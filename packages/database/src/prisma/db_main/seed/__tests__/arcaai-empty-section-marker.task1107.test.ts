/**
 * TASK-1107 OD-1 — the empty-section marker is exactly `Not discussed`.
 *
 * The note comes back as strict JSON with every section key required, so a body that tells the
 * model to omit an empty heading (or bans the words "not discussed") contradicts the platform
 * rules and the output schema. Pins the 22 ArcaAI department bodies and the Catch-All SOAP.
 */
import { describe, expect, it } from 'vitest';

import * as clinical from '../07b-arcaai-clinical-content';
import { DEFAULT_PROMPT_TEMPLATES, TEMPLATE_IDS } from '../07-prompt-template';

const DEPARTMENT_BODIES = Object.entries(clinical).filter(
  ([name]) => name.endsWith('_CONTENT') && name !== 'PRE_SUMMARY_CONTENT',
) as Array<[string, string]>;

const protocolOf = (body: string): string =>
  body.slice(
    body.indexOf('=== SOURCE-OF-TRUTH PROTOCOL'),
    body.indexOf('=== END SOURCE-OF-TRUTH PROTOCOL ===') + '=== END SOURCE-OF-TRUTH PROTOCOL ==='.length,
  );

const languageOf = (body: string): string => {
  const start = body.indexOf('- LANGUAGE.');
  // The LANGUAGE bullet and its "•" sub-bullets end at the next top-level "- " bullet.
  return body.slice(start, body.indexOf('\n- ', start));
};

describe('TASK-1107 OD-1 — ArcaAI department bodies', () => {
  it('covers all 22 department bodies', () => {
    expect(DEPARTMENT_BODIES).toHaveLength(22);
  });

  describe.each(DEPARTMENT_BODIES)('%s', (_name, body) => {
    it('never bans writing "not discussed"', () => {
      expect(body).not.toMatch(/Never write "not mentioned",\s*"not discussed"/);
      expect(body).not.toMatch(/no "not mentioned"/);
    });

    it('RULE 3 names `Not discussed` as the empty-heading marker', () => {
      const rule3 = body.slice(body.indexOf('RULE 3'), body.indexOf('RULE 4'));
      expect(rule3).toContain('exactly `Not discussed`');
    });

    it('never tells the model to omit or exclude a HEADING', () => {
      expect(body).not.toMatch(/omit this heading/i);
      expect(body).not.toMatch(/omit the heading/i);
      expect(body).not.toMatch(/omit the whole heading/i);
      expect(body).not.toMatch(/omit any heading/i);
      expect(body).not.toMatch(/Exclude (any )?headings?/);
      expect(body).not.toMatch(/Omitting a heading/);
      expect(body).not.toMatch(/Omitting the rest/);
      expect(body).not.toMatch(/heading is omitted entirely/);
    });

    it('drops the stale output-shape wording', () => {
      expect(body).not.toContain('numbered exactly');
      expect(body).not.toContain('Emit the note only');
      expect(body).toContain('Return only the note sections.');
      expect(body).toContain('a heading with no content is exactly `Not discussed`.');
      expect(body).toContain('CORRECT Plan of Care: Not discussed');
    });
  });

  it('keeps the SOURCE-OF-TRUTH PROTOCOL byte-identical across all 22 bodies', () => {
    const distinct = new Set(DEPARTMENT_BODIES.map(([, body]) => protocolOf(body)));
    expect(distinct.size).toBe(1);
  });

  it('keeps the LANGUAGE block byte-identical across all 22 bodies', () => {
    const distinct = new Set(DEPARTMENT_BODIES.map(([, body]) => languageOf(body)));
    expect(distinct.size).toBe(1);
    expect([...distinct][0]?.length ?? 0).toBeGreaterThan(200);
  });
});

describe('TASK-1107 OD-1 — Catch-All SOAP', () => {
  const catchAll = DEFAULT_PROMPT_TEMPLATES.find((t) => t.id === TEMPLATE_IDS.CATCHALL_SOAP)!.content;

  it('writes `Not discussed` for an empty section and omits only sub-items', () => {
    expect(catchAll).not.toContain('omit it entirely');
    expect(catchAll).toContain('exactly `Not discussed`');
    expect(catchAll).toMatch(/omit that sub-item/);
  });
});
