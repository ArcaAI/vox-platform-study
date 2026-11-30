// Activity 2.4 — publish the ALaaSv3 context schema (container created in the console) and make it the tenant default.
import fs from 'node:fs';
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
const SCHEMA_ID = '01a19880-431c-7389-913f-d017f2c738e6';
const definition = JSON.parse(fs.readFileSync(new URL('./data/alaasv3_consultation.definition.json', import.meta.url)));
const token = await taToken();
const pub = await call('POST', `/admin/consultation-context-schemas/${SCHEMA_ID}/publish`, { token, body: { definition, changeReason: 'TASK-1118: ALaaSv3 consultation context v1 (clinician find-or-provision, patient demographics, 1..N case notes, 1..N encounter transcripts).' } });
console.log('publish', pub.status, pub.ms + 'ms', JSON.stringify(pub.body).slice(0, 600));
const g = await call('GET', `/admin/consultation-context-schemas/${SCHEMA_ID}`, { token });
const s = unwrap(g);
let def = { status: 'skipped' };
if (!s.isDefault) {
  const r = await call('PATCH', `/admin/consultation-context-schemas/${SCHEMA_ID}`, { token, headers: { 'If-Match': g.headers.etag }, body: { isDefault: true, expectedVersion: Number(String(g.headers.etag).replace(/\D/g, '')) } });
  def = { status: r.status, body: r.status >= 300 ? r.body : undefined };
}
console.log('default', JSON.stringify(def).slice(0, 300));
const me = await call('GET', '/tenants/me/context-schema', { token });
const m = unwrap(me);
console.log('tenants/me/context-schema', me.status, m?.slug ?? m?.schema?.slug, 'kinds', (m?.definition ?? m?.version?.definition)?.kinds?.length);
saveResult('04-schema-publish.json', { publish: { status: pub.status, ms: pub.ms, body: pub.body }, default: def, tenantMe: { status: me.status, body: m } });
