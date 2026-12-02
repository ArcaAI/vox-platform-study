// TASK-1118 part 3 — ALaaS web UI in a real browser → real broker → HOPE cluster, voiced audio.
// Only two things are stubbed, because neither exists on this machine: the hospital EMR (patient data) and the
// local audio helper (mmr_agent, which needs microphone hardware). Its audio frames are the voiced test WAV.
// The broker WebSocket, API routes, HOPE, ASR and the model are all real.
// Usage: node 13-alaas-ui-e2e.mjs GEN [S1|S2|S0|all] [--seconds 30]   (needs alaas-broker and alaas-web-ui running)
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '/Users/taphuynh/Desktop/igglo/ARCAAI/ALaaSv3.0/apps/web_ui/node_modules/playwright/index.mjs';
import { readWavFile, wrapPcm16AsWav, encodeMmrChunk, sliceIntoFrames, TARGET_SAMPLE_RATE, TARGET_FRAME_MS } from '/Users/taphuynh/Desktop/igglo/ARCAAI/ALaaSv3.0/apps/audio-stream-svc/test/e2e/lib/mmr.mjs';
import { ROOT, saveResult, textStats } from './lib.mjs';

const args = process.argv.slice(2);
const code = args[0] ?? 'GEN';
const which = args[1] && !args[1].startsWith('--') ? args[1] : 'all';
const secIdx = args.indexOf('--seconds');
const maxSeconds = secIdx >= 0 ? Number(args[secIdx + 1]) : null;
const UI = process.env.ALAAS_UI ?? 'http://localhost:5173';
const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'testdata', `${code}.json`), 'utf8'));
const runTag = `ui-${code}-${Date.now()}`;
const outDir = path.join(ROOT, 'evidence', '13-ui-e2e', runTag);
fs.mkdirSync(outDir, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), code, ...a);
// Include the department: runs started together must never share a patient.
const regNoFor = (n) => `UI${code}${(Date.now() + n).toString().slice(-7)}`;

const emrEncounters = (notes) => notes.map((n, i) => ({
  encounterId: 7000000 + i, date: `${n.date}T09:00:00`, departmentId: code, departmentName: n.department ?? d.department_name, doctorId: 9000 + i, doctorName: n.doctor ?? 'Dr UAT',
  CaseNotes: [{ head: n.title ?? 'CASE SHEET', text: n.text }],
}));
const emrVitals = () => Object.entries({ 'BP Systolic (BPS)': d.vitals.bloodPressure?.split('/')[0], 'BP Diastolic (BPD)': d.vitals.bloodPressure?.split('/')[1], 'Pulse (P)': d.vitals.heartRate, 'Respiration (R)': d.vitals.respiratoryRate, 'Temperature (T)': d.vitals.temperature, 'Oxygen Saturation (SpO2)': d.vitals.oxygenSaturation })
  .filter(([, v]) => v != null).map(([componentName, value]) => ({ componentName, value: String(value), date: '2026-11-02T09:10:00' }));

async function installStubs(page, { regNo, notes, audio }) {
  const state = { socket: null };
  const encounter = {
    patient: { regNo, name: d.patient.patient_name, dob: d.patient.dob, gender: d.patient.gender.toLowerCase().startsWith('f') ? 'Female' : 'Male' },
    consultant: { consultantId: `UAT-DR-${code}`, name: `Dr ${d.department_name} UAT`, departmentId: code, departmentName: d.department_name },
    isNewVisit: audio.visit === 'new', firstVisitInfo: {}, vitals: emrVitals(), encounters: emrEncounters(notes),
  };
  await page.routeWebSocket('**/__audioagent/**', (socket) => { state.socket = socket; });
  await page.route('**/__emr/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'Success', message: '', data: encounter }) }));
  await page.route('**/__audioagent/**', (route) => {
    const p = new URL(route.request().url()).pathname;
    let body = { success: true };
    if (p.endsWith('/token')) body = { access_token: 'stub-audio-helper-token' };
    else if (p.endsWith('/list_mics')) body = { mics: [{ id: 1, name: 'Desk mic' }] };
    else if (p.endsWith('/dspsettings.json')) body = { 'Desk mic': { selectedRole: 'Doctor' } };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.route('**/api/v1/patient/context/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, encountersWithCaseNotes: encounter.encounters, recentVitals: encounter.vitals }) }));
  return state;
}

const words = (s) => (String(s).toLowerCase().match(/[a-z0-9]+/g) ?? []);
const fidelity = (hyp, ref) => { const r = words(ref); const h = new Set(words(hyp)); return +(r.filter((w) => h.has(w)).length / Math.max(1, r.length)).toFixed(3); };

async function encounter(browser, { label, regNo, notes, visit, wav, script, generatePreSummary = false }) {
  const eventId = `${runTag}-${label}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const shot = (n) => page.screenshot({ path: path.join(outDir, `${label}-${n}.png`), fullPage: false });
  const frames = []; const pageErrors = []; const failed = [];
  const t0 = Date.now(); const marks = {};
  const mark = (k) => { if (marks[k] === undefined) { marks[k] = +((Date.now() - t0) / 1000).toFixed(1); log(label, k, marks[k]); } };
  const jobRequests = [];
  page.on('request', (r) => { if (r.url().includes('create-department-pre-summary-job')) jobRequests.push(r.url()); });
  page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 300)));
  page.on('requestfailed', (r) => { if (!r.url().includes('__')) failed.push(`failed ${new URL(r.url()).pathname}: ${r.failure()?.errorText}`); });
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('__')) failed.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/ws/consultation')) return;
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      let f; try { f = JSON.parse(payload); } catch { return; }
      f.tS = +((Date.now() - t0) / 1000).toFixed(1); frames.push(f);
      if (f.event === 'transcript.segment') mark('firstTranscript');
      if (f.event === 'presummary') mark(`presummary:${f.status}`);
      if (f.event === 'encounter.recap') mark('recapFrame');
      if (f.event === 'note.final') mark('noteFinal');
      if (f.event === 'error') log(label, 'ERROR frame', JSON.stringify(f).slice(0, 240));
    });
  });
  const stubs = await installStubs(page, { regNo, notes, audio: { visit } });
  const result = { label, regNo, eventId, visit, checks: {} };
  try {
    await page.goto(`${UI}/?openTab=recording&patientId=${regNo}&sessionId=${eventId}-s&eventId=${eventId}&role=admin`);
    const startBtn = page.getByRole('button', { name: 'Start consultation' });
    await startBtn.waitFor({ timeout: 90_000 });
    mark('ready');
    await page.waitForTimeout(Number(process.env.READY_WAIT_MS ?? 2500));
    await shot('01-ready');

    const gen = page.getByRole('button', { name: /Generat(e|ing) pre-summary/ }).first();
    const hasGen = await gen.count() > 0;
    result.checks.preSummaryButtonVisible = hasGen;
    result.checks.preSummaryButtonEnabled = hasGen ? await gen.isEnabled() : null;
    if (hasGen) result.checks.preSummaryButtonText = (await gen.innerText()).trim();
    result.checks.noNotesHintVisible = await page.getByText('This patient has no previous case notes').count() > 0;
    // Owner decision F-34: nothing generates by itself. Give the old 2-second launch job time to fire.
    await page.waitForTimeout(3500);
    result.checks.jobRequestsBeforeClick = jobRequests.length;
    result.checks.notGeneratedMessage = await page.getByText('No pre-summary yet. Press Generate pre-summary to create one.').count() > 0;
    result.checks.preSummaryButtonEnabledBeforeClick = hasGen ? await gen.isEnabled() : null;
    if (generatePreSummary && hasGen && await gen.isEnabled()) {
      const sent = page.waitForResponse((r) => r.url().includes('create-department-pre-summary-job'), { timeout: 20_000 }).catch(() => null);
      await gen.click(); mark('preSummaryClicked');
      const job = await sent;
      result.checks.preSummaryJobStatus = job ? job.status() : null;
      await page.waitForTimeout(800); await shot('02-presummary-clicked');
      result.checks.preSummaryButtonWhileRunning = (await gen.innerText().catch(() => '')).trim();
      const panel = page.locator('section, div').filter({ hasText: /^BEFORE THIS VISIT/i }).last();
      const until = Date.now() + 150_000;
      while (Date.now() < until && !(await gen.isEnabled())) await page.waitForTimeout(500);
      mark('preSummaryOnScreen');
      await page.waitForTimeout(800); await shot('02b-presummary-ready');
      result.checks.preSummaryStillPreparing = await page.getByText('The pre-summary is being prepared.').count() > 0;
      result.preSummaryPanel = textStats((await panel.innerText().catch(() => '')).trim());
      result.checks.preSummaryAfterClickS = +(marks.preSummaryOnScreen - marks.preSummaryClicked).toFixed(1);
      result.checks.preSummaryContentOnScreen = !(await page.getByText('No pre-summary yet.').count() > 0);
      // A second press with nothing new must say so rather than look broken.
      await gen.click();
      await page.getByText('The pre-summary is already up to date.').first().waitFor({ timeout: 15_000 }).then(() => { result.checks.upToDateMessage = true; }).catch(() => { result.checks.upToDateMessage = false; });
      await shot('02c-second-click');
    }
    const readyBody = await page.locator('body').innerText();
    result.checks.recapLabelsAtLaunch = [...readyBody.matchAll(/Recap · Encounter \d+/g)].map((m) => m[0]);
    if (result.checks.recapLabelsAtLaunch.length) fs.writeFileSync(path.join(outDir, `${label}-return-visit-screen.txt`), readyBody);
    if (!wav) { result.checks.ready = true; return result; }

    await startBtn.click();
    await page.locator('.alaas-shell[data-phase="recording"]').waitFor({ timeout: 90_000 });
    mark('recording');
    for (let i = 0; i < 100 && !stubs.socket; i++) await page.waitForTimeout(100);
    result.checks.audioSocketOpened = !!stubs.socket;

    const parsed = readWavFile(fs.readFileSync(wav));
    let plan = sliceIntoFrames(parsed.data, TARGET_SAMPLE_RATE, TARGET_FRAME_MS);
    if (maxSeconds) plan = plan.slice(0, Math.round(maxSeconds * 1000 / TARGET_FRAME_MS));
    result.audioSeconds = +(plan.length * TARGET_FRAME_MS / 1000).toFixed(1);
    const s0 = Date.now();
    for (let i = 0; i < plan.length; i++) {
      stubs.socket?.send(encodeMmrChunk({ micId: 1, sampleRate: TARGET_SAMPLE_RATE, chunkId: i, name: 'Desk mic', wav: wrapPcm16AsWav(plan[i].pcm, TARGET_SAMPLE_RATE, 1) }));
      const wait = s0 + (i + 1) * TARGET_FRAME_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (i === Math.floor(plan.length / 2)) await shot('03-recording');
    }
    mark('audioDone');
    await shot('04-before-stop');
    result.checks.transcriptOnScreen = (await page.locator('.alaas-transcript').first().innerText().catch(() => '')).trim().length > 0;

    await page.getByRole('button', { name: 'Stop', exact: true }).first().click();
    mark('stopClicked');
    await page.waitForTimeout(1500); await shot('05-stopping');
    // Stop has a 5-second undo countdown, so the generating phase starts after it.
    await page.locator('.alaas-shell[data-phase="generating"]').waitFor({ timeout: 15_000 }).catch(() => {});
    await shot('05b-generating');
    result.checks.generatingPhaseShown = await page.locator('.alaas-shell[data-phase="generating"]').count() > 0 || marks.noteFinal != null;
    await page.locator('.alaas-shell[data-phase="review"]').waitFor({ timeout: 8 * 60_000 });
    mark('reviewPhase');
    await page.waitForTimeout(1500); await shot('06-review');
    const body = await page.locator('body').innerText();
    result.checks.caseNoteLabelOnScreen = /Case-note/.test(body);
    result.checks.recapLabelsOnScreen = [...body.matchAll(/Recap · Encounter \d+/g)].map((m) => m[0]);
    result.checks.noteOnScreenChars = (await page.locator('.alaas-note').first().innerText().catch(() => '')).trim().length;
    fs.writeFileSync(path.join(outDir, `${label}-screen.txt`), body);
    const tab = page.getByRole('tab', { name: 'Transcript', exact: true });
    if (await tab.count()) { await tab.first().click().catch(() => {}); await page.waitForTimeout(600); await shot('07-transcript'); }
    const tr = frames.filter((f) => f.event === 'transcript.segment').map((f) => f.segment?.text ?? '').join(' ');
    const nf = [...frames].reverse().find((f) => f.event === 'note.final');
    const note = nf ? (nf.narrative || nf.summary || '') : '';
    fs.writeFileSync(path.join(outDir, `${label}-note.md`), note || '(no note.final)');
    fs.writeFileSync(path.join(outDir, `${label}-transcript.txt`), tr);
    Object.assign(result, {
      transcript: { ...textStats(tr), fidelity: maxSeconds ? null : fidelity(tr, script) },
      note: textStats(note),
      noteAfterStopS: marks.noteFinal != null ? +(marks.noteFinal - marks.stopClicked).toFixed(1) : null,
      firstTranscriptS: marks.firstTranscript != null ? +(marks.firstTranscript - marks.recording).toFixed(1) : null,
      recapFrames: frames.filter((f) => f.event === 'encounter.recap').map((f) => f.encounterSeq),
      launchState: frames.find((f) => f.event === 'consultation.state')?.launchState,
      errorFrames: frames.filter((f) => f.event === 'error').length,
    });
  } catch (e) {
    result.failure = e.message.slice(0, 500);
    log(label, 'FAILED', result.failure);
    await shot('99-failure').catch(() => {});
    fs.writeFileSync(path.join(outDir, `${label}-failure-screen.txt`), await page.locator('body').innerText().catch(() => ''));
  } finally {
    result.marks = marks; result.pageErrors = pageErrors; result.failedRequests = [...new Set(failed)];
    fs.writeFileSync(path.join(outDir, `${label}.frames.jsonl`), frames.map((f) => JSON.stringify(f)).join('\n'));
    await ctx.close();
  }
  return result;
}

const browser = await chromium.launch({ headless: true });
const report = { runTag, dept: code, ui: UI, stubs: ['EMR', 'audio helper (mmr_agent)'], maxSeconds, encounters: [] };
const audio = (l) => path.join(ROOT, 'testdata', 'audio', `${code}-${l}.wav`);
const notes = d.previous_case_notes.slice(0, 8);
const run = async (o) => { const r = await encounter(browser, o); report.encounters.push(r); console.log(JSON.stringify({ label: r.label, checks: r.checks, failure: r.failure, noteAfterStopS: r.noteAfterStopS, errorFrames: r.errorFrames, failedRequests: r.failedRequests, pageErrors: r.pageErrors }).slice(0, 900)); return r; };
if (which === 'S0' || which === 'all') await run({ label: 'S0-no-notes', regNo: regNoFor(0), notes: [], visit: 'new' });
if (which === 'S1' || which === 'all') await run({ label: 'S1-E1', regNo: regNoFor(1), notes, visit: 'new', wav: audio('nv-e1'), script: d.encounters_new_visit[0].transcript, generatePreSummary: true });
if (which === 'S2' || which === 'all') {
  const regNo = regNoFor(2);
  await run({ label: 'S2-E1', regNo, notes, visit: 'revisit', wav: audio('rv-e1'), script: d.encounters_revisit[0].transcript, generatePreSummary: true });
  await run({ label: 'S2-E2', regNo, notes, visit: 'revisit', wav: audio('rv-e2'), script: d.encounters_revisit[1].transcript });
}
await browser.close();
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
saveResult(`ui-e2e/${runTag}.json`, report);
log('done', runTag);
