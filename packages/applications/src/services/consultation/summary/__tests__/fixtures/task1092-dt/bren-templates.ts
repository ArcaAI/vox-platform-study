/**
 * TASK-1092 lane DT — the frozen ArcaAI Breast & Endocrine (BREN) v3 Document templates
 * (`arcaai-bren-soap-new-visit` / `arcaai-bren-soap-revisit`): their headings, in the template's
 * order, as `seed/27-document-template-library.ts` parses them from the department's v3 prompt bodies.
 */
import type { TemplateSection } from '../../../note-template-conformance';

const keyOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
const sections = (titles: string[]): TemplateSection[] => titles.map((title) => ({ key: keyOf(title), title }));

export const BREN_NEW_VISIT = sections([
  'Patient Demographics',
  'Risk Factors & Exposures',
  'Personal & Reproductive History',
  'Family History',
  'Presenting Complaints',
  'History of Illness',
  'Past Medical & Surgical History',
  'Treatment History',
  'Medications & Allergies',
  'Physical Examination',
  'Investigations',
  'Diagnosis',
  'Plan of Care',
  'Patient Education & Consent',
]);

export const BREN_REVISIT = sections([
  'Patient Identifiers',
  'Interval Since Last Visit',
  'Review of Previous Plan & Adherence',
  'Presenting Complaints & Updates',
  'Clinical Examination Updates',
  'Investigations Compared',
  'Treatment History & Response',
  'New Findings & Complications',
  'Plan of Care – Current',
  'Follow-Up & Monitoring Strategy',
  'Patient Education & Consent',
  'Prepared By & Signatories',
]);
