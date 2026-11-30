// Department × visit-type DocumentTemplates (note shapes from ALaaSDocs) — bound by the summary agents / workflow nodes.
import fs from 'node:fs';
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
const dir = new URL('./data/doc-templates/', import.meta.url);
const files = fs.readdirSync(dir).filter((f) => /^[a-z]+_(new_visit|revisit)\.json$/.test(f)).sort();
const token = await taToken();
const existing = unwrap(await call('GET', '/admin/document-templates?limit=200', { token }));
const bySlug = Object.fromEntries((Array.isArray(existing) ? existing : existing.items).map((t) => [t.slug, t]));
const rows = [];
for (const f of files) {
  const t = JSON.parse(fs.readFileSync(new URL(f, dir)));
  let id = bySlug[t.slug]?.id; let created = 'exists';
  if (!id) {
    const r = await call('POST', '/admin/document-templates', { token, body: { slug: t.slug, name: t.name, description: t.description } });
    if (r.status >= 300) { rows.push({ slug: t.slug, create: r.status, err: JSON.stringify(r.body?.subErrors ?? r.body?.message).slice(0, 200) }); continue; }
    id = unwrap(r).id; created = r.status;
  }
  const p = await call('POST', `/admin/document-templates/${id}/publish`, { token, body: { shape: t.shape, changeReason: 'TASK-1118: ALaaSDocs reference headings' } });
  rows.push({ slug: t.slug, id, create: created, publish: p.status, sections: t.shape.sections.length, err: p.status >= 300 ? JSON.stringify(p.body?.findings ?? p.body?.message).slice(0, 200) : undefined });
}
console.table(rows.map(({ id, ...r }) => r));
saveResult('05-document-templates.json', rows);
