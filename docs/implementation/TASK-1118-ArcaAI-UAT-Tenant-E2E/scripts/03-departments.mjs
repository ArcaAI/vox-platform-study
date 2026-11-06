// Activity 2.3 — departments for the ALaaS EMR codes (SURG was created through the console UI).
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
export const DEPTS = [
  ['GEN', 'General Medicine', 'General Medicine OPD (ALaaS code GEN; Psychiatry, PM&R, Anaesthesia, Gastro, Med Onc, Pulmonology, Geriatrics map here).'],
  ['SURG', 'Surgery', null],
  ['RHEUM', 'Rheumatology', 'Rheumatology clinic — inflammatory arthritis, connective tissue disease, DMARD/biologic monitoring.'],
  ['NEUR', 'Neurology', 'Neurology clinic (also Interventional Radiology & Neurology) — seizures, stroke follow-up, headache, neuropathy.'],
  ['ORTH', 'Orthopedics', 'Orthopaedics clinic — fractures, joint and spine disorders, post-operative review.'],
  ['HEME', 'Hematology', 'Haematology clinic — anaemias, cytopenias, coagulation and haematological malignancy follow-up.'],
  ['BREN', 'Breast & Endocrine', 'Breast & Endocrine surgery clinic — breast lumps, thyroid/parathyroid, endocrine surgical review.'],
  ['DERM', 'Dermatology', 'Dermatology clinic — eczema, psoriasis, infections, pigmentary and hair/nail disorders.'],
  ['DIET', 'Dietetics', 'Clinical dietetics — medical nutrition therapy, weight, diabetes and renal diets.'],
  ['NEPH', 'Nephrology', 'Nephrology clinic — CKD, AKI follow-up, dialysis and transplant review.'],
  ['SONC', 'Surgical Oncology', 'Surgical oncology clinic — cancer surgery planning, post-operative and surveillance review.'],
];
const token = await taToken();
const listed = unwrap(await call('GET', '/admin/departments?limit=100', { token }));
const byCode = Object.fromEntries((Array.isArray(listed) ? listed : listed.items).map((d) => [d.code, d]));
const rows = [];
for (const [code, name, description] of DEPTS) {
  const have = byCode[code];
  if (have && have.name === name) { rows.push({ code, name, id: have.id, action: 'exists', status: 200 }); continue; }
  if (have) {
    const g = await call('GET', `/admin/departments/${have.id}`, { token });
    const etag = g.headers.etag;
    const r = await call('PATCH', `/admin/departments/${have.id}`, { token, headers: { 'If-Match': etag }, body: { name, description } });
    rows.push({ code, name, id: have.id, action: `rename from "${have.name}"`, status: r.status, ms: r.ms, err: r.status >= 300 ? r.body?.message : undefined });
    continue;
  }
  const r = await call('POST', '/admin/departments', { token, body: { code, name, description } });
  rows.push({ code, name, id: unwrap(r)?.id, action: 'create', status: r.status, ms: r.ms, err: r.status >= 300 ? r.body?.message : undefined });
}
console.table(rows);
saveResult('03-departments.json', rows);
