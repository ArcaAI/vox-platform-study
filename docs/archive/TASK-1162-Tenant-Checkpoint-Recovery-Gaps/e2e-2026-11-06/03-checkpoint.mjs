// Checkpoint e2e on the cluster. Usage: node 03-checkpoint.mjs baseline|create|download|open|dup|replace|mutate|guards|restore|compare
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { REPO, HERE, call, unwrap, items, brief, state, save, result, superToken, tenantAdminToken, adminPassword } from './common.mjs';
import { snapshot } from './snapshot.mjs';
const WORK = `${REPO}/.e2e-tools/ckpt-broker/archive`;
fs.mkdirSync(WORK, { recursive: true, mode: 0o700 });
const s = state(); const T = s.tenantId; const base = `/admin/tenants/${T}/checkpoints`;
const sup = await superToken();
const opts = { token: sup, tenant: T };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const safe = (c) => ({ id: c.id, label: c.label, kind: c.kind, origin: c.origin, status: c.status, includesMedia: c.includesMedia, passphraseProtected: c.passphraseProtected, sizeBytes: c.sizeBytes, failureReason: c.failureReason, failureDetail: c.failureDetail, createdAt: c.createdAt });
async function waitCheckpoint(id, minutes = 25) {
  const end = Date.now() + minutes * 60_000; let last = '';
  while (Date.now() < end) {
    const c = unwrap(await call('GET', `${base}/${id}`, opts));
    const line = `${c.status} ${JSON.stringify(c.progress ?? null)}`;
    if (line !== last) { console.log(new Date().toISOString().slice(11, 19), line.slice(0, 160)); last = line; }
    if (['READY', 'FAILED', 'CANCELLED'].includes(c.status)) return c;
    await sleep(5000);
  }
  throw new Error('checkpoint timed out');
}
async function upload(file, label) {
  const size = fs.statSync(file).size;
  const init = await call('POST', `${base}/uploads`, { ...opts, body: { filename: label, sizeBytes: size } });
  if (init.status >= 300) throw new Error(`init ${init.status} ${brief(init)}`);
  const b = unwrap(init);
  console.log('init keys', Object.keys(b).join(','));
  const parts = b.parts ?? b.partTargets ?? b.urls; const partSize = b.partSizeBytes ?? b.partSize ?? Math.ceil(size / parts.length);
  const fd = fs.openSync(file, 'r'); const done = [];
  for (const [i, p] of parts.entries()) {
    const buf = Buffer.alloc(Math.min(partSize, size - i * partSize));
    fs.readSync(fd, buf, 0, buf.length, i * partSize);
    const r = await fetch(p.url, { method: 'PUT', body: buf });
    if (!r.ok) throw new Error(`part ${i + 1} ${r.status}`);
    done.push({ partNumber: p.partNumber ?? i + 1, etag: r.headers.get('etag') });
  }
  fs.closeSync(fd);
  const uploadId = b.uploadId ?? b.multipartUploadId ?? b.id;
  const c = await call('POST', `${base}/uploads/${encodeURIComponent(uploadId)}/complete`, { ...opts, body: { parts: done } });
  console.log('complete', c.status, c.status >= 300 ? brief(c) : '');
  if (c.status >= 300) throw new Error('complete failed');
  return waitCheckpoint(unwrap(c).id, 15);
}
const step = process.argv[2];
if (step === 'baseline') { const b = await snapshot(); fs.writeFileSync(`${WORK}/baseline.json`, JSON.stringify(b, null, 2)); result('03a-baseline', Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.count]))); console.log(Object.entries(b).map(([k, v]) => `${k}=${v.count}`).join(' ')); }
if (step === 'create') {
  const passphrase = crypto.randomBytes(18).toString('base64url');
  const r = await call('POST', base, { ...opts, body: { label: 'e2e before restore', includesMedia: true, passphrase } });
  console.log('create', r.status, r.status >= 300 ? brief(r) : '');
  if (r.status >= 300) process.exit(1);
  save({ cp1: unwrap(r).id, passphrase });
  const c = await waitCheckpoint(unwrap(r).id);
  result('03b-checkpoint-created', safe(c)); console.log(JSON.stringify(safe(c)));
}
if (step === 'download') {
  const r = await call('POST', `${base}/${s.cp1}/download-url`, opts);
  console.log('download-url', r.status, Object.keys(unwrap(r) ?? {}).join(','));
  const u = new URL(unwrap(r).url); console.log('host', u.host);
  const res = await fetch(unwrap(r).url);
  const file = `${WORK}/${s.cp1}.hcp`;
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  const row = unwrap(await call('GET', `${base}/${s.cp1}`, opts));
  const out = { http: res.status, bytes: fs.statSync(file).size, rowSizeBytes: row.sizeBytes, sizeMatches: fs.statSync(file).size === Number(row.sizeBytes), sha256: sha(file) };
  save({ cp1File: file }); result('03c-download', out); console.log(JSON.stringify(out));
}
if (step === 'open') {
  const out = `${WORK}/opened-${Date.now()}`;
  const txt = execFileSync('pnpm', ['-s', 'checkpoint:open', s.cp1File, '--out', out], { cwd: REPO, env: { ...process.env, HOPE_CHECKPOINT_PASSPHRASE: s.passphrase }, encoding: 'utf8' });
  console.log(txt.slice(0, 700));
  save({ openedDir: out });
}
if (step === 'dup') {
  const c = await upload(s.cp1File, 'duplicate-attempt.hcp');
  result('03e-upload-duplicate', safe(c)); console.log(JSON.stringify(safe(c)));
}
if (step === 'replace') {
  const d = await call('DELETE', `${base}/${s.cp1}`, opts);
  console.log('delete original', d.status, d.status >= 300 ? brief(d) : '');
  const c = await upload(s.cp1File, 'restored-from-laptop.hcp');
  if (c.status === 'READY') save({ cp2: c.id });
  result('03f-upload', safe(c)); console.log(JSON.stringify(safe(c)));
}
if (step === 'tamper') {
  const bad = `${WORK}/tampered.hcp`; const buf = fs.readFileSync(s.cp1File); buf[Math.floor(buf.length / 2)] ^= 0xff; fs.writeFileSync(bad, buf);
  const c = await upload(bad, 'tampered.hcp'); fs.rmSync(bad);
  result('03g-upload-tampered', safe(c)); console.log(JSON.stringify(safe(c)));
}
if (step === 'mutate') {
  const ta = await tenantAdminToken(); const log = []; const note = (what, r) => { log.push({ what, status: r.status, err: r.status >= 300 ? brief(r).slice(0, 200) : undefined }); console.log(what, r.status, r.status >= 300 ? brief(r).slice(0, 200) : ''); };
  const nurse = s.users.find((u) => u.username === 'ckpt_nurse');
  note('delete user ckpt_nurse', await call('DELETE', `/admin/users/${nurse.id}`, { token: ta }));
  const agents = items(await call('GET', '/admin/agents?limit=300', { token: ta }));
  const pre = agents.find((a) => a.slug === 'uat-gen-pre-summary');
  note('delete agent uat-gen-pre-summary', await call('DELETE', `/admin/agents/${pre.id}`, { token: ta, headers: { 'If-Match': (await call('GET', `/admin/agents/${pre.id}`, { token: ta })).headers.etag } }));
  const g = await call('GET', `/admin/departments/${s.departmentId}`, { token: ta });
  note('edit department GEN', await call('PATCH', `/admin/departments/${s.departmentId}`, { token: ta, headers: { 'If-Match': g.headers.etag }, body: { description: 'CHANGED AFTER CHECKPOINT' } }));
  note('add department LATE', await call('POST', '/admin/departments', { token: ta, body: { code: 'LATE', name: 'Added After Checkpoint' } }));
  const roles = items(await call('GET', '/admin/rbac/roles?limit=100', { token: ta }));
  note('add user ckpt_late', await call('POST', '/admin/users', { token: ta, body: { username: 'ckpt_late', password: `Ck1-${crypto.randomBytes(12).toString('base64url')}!a`, email: 'ckpt_late@example.test', roleId: roles.find((x) => x.name === 'NURSE').id, departmentId: s.departmentId, isPrimaryDepartment: true } }));
  const cons = items(await call('GET', '/admin/consultations?limit=10', { token: ta }));
  const cg = await call('GET', `/admin/consultations/${cons[0].id}`, { token: ta });
  note('delete consultation', await call('DELETE', `/admin/consultations/${cons[0].id}`, { token: ta, headers: cg.headers.etag ? { 'If-Match': cg.headers.etag } : {} }));
  const m = await snapshot(); fs.writeFileSync(`${WORK}/mutated.json`, JSON.stringify(m, null, 2));
  result('03h-mutations', { log, counts: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.count])) });
  console.log(Object.entries(m).map(([k, v]) => `${k}=${v.count}`).join(' '));
}
if (step === 'guards') {
  const ta = await tenantAdminToken(); const url = `${base}/${s.cp2}/restore`; const categories = ['CONFIG_CONTENT', 'USERS_ACCESS', 'CLINICAL']; const out = [];
  const t = async (name, o, expect) => { const r = await call('POST', url, o); out.push({ name, status: r.status, expect, code: r.body?.code, pass: r.status === expect }); console.log(name, r.status, 'expected', expect, r.body?.code ?? ''); };
  await t('no password or name', { ...opts, body: { categories, reason: 'TASK-1162 cluster e2e guard check' } }, 428);
  await t('wrong tenant name', { ...opts, body: { categories, reason: 'TASK-1162 cluster e2e guard check', password: adminPassword(), confirmationName: 'Not The Tenant' } }, 400);
  await t('tenant admin asks for CLINICAL', { token: ta, body: { categories, reason: 'TASK-1162 cluster e2e guard check', password: s.tenantAdmin.password, confirmationName: s.tenantName } }, 403);
  result('03i-restore-guards', out);
}
if (step === 'restore') {
  const r = await call('POST', `${base}/${s.cp2}/restore`, { ...opts, body: { categories: ['CONFIG_CONTENT', 'USERS_ACCESS', 'CLINICAL'], reason: 'TASK-1162 cluster e2e', password: adminPassword(), confirmationName: s.tenantName } });
  console.log('restore', r.status, r.status >= 300 ? brief(r) : '');
  if (r.status >= 300) process.exit(1);
  const id = unwrap(r).id; save({ restoreId: id });
  const end = Date.now() + 20 * 60_000; let last = ''; let d;
  while (Date.now() < end) {
    d = unwrap(await call('GET', `${base}/restores/${id}`, opts));
    if (d.status !== last) { console.log(new Date().toISOString().slice(11, 19), d.status); last = d.status; }
    if (/^(COMPLETED|FAILED|SUCCEEDED|CANCELLED|DONE)/.test(d.status ?? '')) break;
    await sleep(3000);
  }
  result('03j-restore', d); console.log(JSON.stringify({ status: d.status, keys: Object.keys(d) }).slice(0, 400));
  console.log(JSON.stringify(d.counts ?? d.summary ?? {}).slice(0, 900)); console.log(JSON.stringify(d.warnings ?? []).slice(0, 700)); console.log(d.failureReason ?? '', d.failureDetail ?? '');
}
if (step === 'compare') {
  const b = JSON.parse(fs.readFileSync(`${WORK}/baseline.json`, 'utf8')); const m = JSON.parse(fs.readFileSync(`${WORK}/mutated.json`, 'utf8')); const a = await snapshot();
  fs.writeFileSync(`${WORK}/after.json`, JSON.stringify(a, null, 2));
  const rows = [];
  for (const k of Object.keys(b)) {
    const bi = b[k].rows; const ai = a[k].rows;
    const missing = Object.keys(bi).filter((i) => !ai[i]).map((i) => bi[i].label); const extra = Object.keys(ai).filter((i) => !bi[i]).map((i) => ai[i].label);
    const changed = Object.keys(bi).filter((i) => ai[i] && bi[i].hash && bi[i].hash !== ai[i].hash).map((i) => bi[i].label);
    rows.push({ list: k, baseline: b[k].count, damaged: m[k].count, after: a[k].count, missing, extra, changed });
  }
  console.table(rows.map((r) => ({ ...r, missing: r.missing.join(',').slice(0, 40), extra: r.extra.join(',').slice(0, 40), changed: r.changed.join(',').slice(0, 40) })));
  result('03k-compare', rows);
}
if (step === 'mutate2') {
  const ta = await tenantAdminToken(); const log = []; const note = (what, r) => { log.push({ what, status: r.status, err: r.status >= 300 ? brief(r).slice(0, 200) : undefined }); console.log(what, r.status, r.status >= 300 ? brief(r).slice(0, 200) : ''); };
  const g = await call('GET', `/admin/departments/${s.departmentId}`, { token: ta });
  note('edit department GEN', await call('PATCH', `/admin/departments/${s.departmentId}`, { token: ta, headers: { 'If-Match': g.headers.etag }, body: { description: 'CHANGED AFTER CHECKPOINT', expectedVersion: unwrap(g).version } }));
  const agents = items(await call('GET', '/admin/agents?limit=300', { token: ta }));
  const ner = agents.find((a) => a.slug === 'uat-medical-ner');
  const ag = await call('GET', `/admin/agents/${ner.id}`, { token: ta });
  note('edit agent uat-medical-ner', await call('PATCH', `/admin/agents/${ner.id}`, { token: ta, headers: { 'If-Match': ag.headers.etag }, body: { description: 'CHANGED AFTER CHECKPOINT' } }));
  note('add prompt template', await call('POST', '/admin/prompt-templates', { token: ta, body: { name: 'Added After Checkpoint', description: 'stray', content: 'Summarise the clinical note.', category: 'SUMMARY', scope: 'DEPARTMENT_DEFAULT', departmentId: s.departmentId, variables: [], tags: ['stray'] } }));
  const m = await snapshot(); fs.writeFileSync(`${WORK}/mutated.json`, JSON.stringify(m, null, 2));
  result('03h2-mutations', { log, counts: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.count])) });
  console.log(Object.entries(m).map(([k, v]) => `${k}=${v.count}`).join(' '));
}
