// TASK-1118 part 3 — ALaaSv3 (local broker) → HOPE cluster e2e over the broker WebSocket, real (voiced) audio.
// S1: 1-encounter new visit. S2: 2-encounter revisit (Recap of E1, then Case-note of E2).
// Usage: node 10-alaas-e2e.mjs GEN [S1|S2|all]   (env ALAAS_WS default ws://localhost:4000/ws/consultation)
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from '/Users/taphuynh/Desktop/igglo/ARCAAI/ALaaSv3.0/apps/audio-stream-svc/node_modules/ws/wrapper.mjs';
import { readWavFile, wrapPcm16AsWav, encodeMmrChunk, sliceIntoFrames, TARGET_SAMPLE_RATE, TARGET_FRAME_MS } from '/Users/taphuynh/Desktop/igglo/ARCAAI/ALaaSv3.0/apps/audio-stream-svc/test/e2e/lib/mmr.mjs';
import { ROOT, saveResult, textStats } from './lib.mjs';

const code = process.argv[2] ?? 'GEN';
const which = process.argv[3] ?? 'all';
const WS_URL = process.env.ALAAS_WS ?? 'ws://localhost:4000/ws/consultation';
const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'testdata', `${code}.json`), 'utf8'));
const runTag = `alaas-${code}-${Date.now()}`;
const outDir = path.join(ROOT, 'evidence', '10-alaas-e2e', runTag);
fs.mkdirSync(outDir, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), code, ...a);
// One EMR patient per SCENARIO: a shared regNo makes S1's encounter part of S2's history.
let regNo = `UAT${Date.now().toString().slice(-8)}`;

function identity(eventId, visitType) {
  return {
    sessionId: `${eventId}-s`, eventId,
    clinician: { consultantId: `UAT-DR-${code}`, userId: `UAT-DR-${code}`, username: `Dr ${d.department_name} UAT` },
    departmentId: code /* open.departmentId is required; the CODE drives HOPE routing */, departmentCode: code, visitType, languageMode: 'en',
    patient: { regNo, name: d.patient.patient_name, dob: d.patient.dob, gender: d.patient.gender.toLowerCase().startsWith('f') ? 'F' : 'M' },
    priorVisits: d.previous_case_notes.slice(0, 8).map(({ id, ...n }) => n),
    priorCaseNotes: d.previous_case_notes.slice(0, 8).map((n) => n.text),
    vitals: d.vitals,
    investigations: d.investigations,
  };
}

/** One encounter: open → (recap?) → start → stream WAV at real time → stop → note. */
function encounter({ eventId, visitType, wav, label, expectRecap }) {
  return new Promise((resolve) => {
    const frames = [];
    const jsonl = fs.createWriteStream(path.join(outDir, `${label}.frames.jsonl`));
    const t0 = Date.now();
    const marks = {};
    const mark = (k) => { if (marks[k] === undefined) { marks[k] = Date.now() - t0; log(label, k, `${(marks[k] / 1000).toFixed(1)}s`); } };
    const parsed = readWavFile(fs.readFileSync(wav)); // { sampleRate, channels, data: PCM16 Buffer }
    if (parsed.sampleRate !== TARGET_SAMPLE_RATE || parsed.channels !== 1) throw new Error(`${wav}: need ${TARGET_SAMPLE_RATE} Hz mono`);
    const plan = sliceIntoFrames(parsed.data, TARGET_SAMPLE_RATE, TARGET_FRAME_MS); // [{ index, pcm }]
    const ws = new WebSocket(WS_URL);
    let started = false; let stopped = false; let i = 0; let done = false;
    const finish = (reason) => {
      if (done) return; done = true; try { ws.close(); } catch {}
      jsonl.end();
      resolve({ label, eventId, reason, marks, frames, audioSeconds: +(plan.length * TARGET_FRAME_MS / 1000).toFixed(1) });
    };
    const cap = setTimeout(() => finish('hard-cap'), (plan.length * TARGET_FRAME_MS) + 15 * 60_000);
    const sendFrames = () => {
      if (stopped || done) return;
      if (i >= plan.length) { stopped = true; ws.send(JSON.stringify({ type: 'stop', persistSnapshot: true })); mark('stopSent'); return; }
      const wavBody = wrapPcm16AsWav(plan[i].pcm, TARGET_SAMPLE_RATE, 1);
      ws.send(encodeMmrChunk({ micId: 1, sampleRate: TARGET_SAMPLE_RATE, chunkId: i, name: 'Desk mic', wav: wavBody }));
      i++;
      const next = t0 + (marks.startSent ?? 0) + i * TARGET_FRAME_MS - Date.now();
      setTimeout(sendFrames, Math.max(0, next));
    };
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'open', ...identity(eventId, visitType) })); mark('openSent'); });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let f; try { f = JSON.parse(String(data)); } catch { return; }
      f.tMs = Date.now() - t0; frames.push(f); jsonl.write(JSON.stringify(f) + '\n');
      if (f.event === 'error') log(label, 'ERROR frame', JSON.stringify(f).slice(0, 300));
      if (f.event === 'consultation.state') marks.launchState ??= f.launchState;
      if (f.event === 'consultation.state' && !started) {
        mark('stateReceived'); started = true;
        ws.send(JSON.stringify({ type: 'mic.hint', micId: 1, label: 'Desk mic' }));
        ws.send(JSON.stringify({ type: 'start' })); mark('startSent');
        setTimeout(sendFrames, TARGET_FRAME_MS);
      }
      if (f.event === 'encounter.recap') mark('recapReceived');
      if (f.event === 'presummary') mark(`presummary:${f.status}`);
      if (f.event === 'transcript.segment') mark('firstTranscript');
      if (f.event === 'transcript.final') mark('transcriptFinal');
      if (f.event === 'note.final') { mark('noteFinal'); setTimeout(() => finish('note.final'), 1500); }
    });
    ws.on('error', (e) => { log(label, 'ws error', e.message); finish('ws-error'); });
    ws.on('close', () => { clearTimeout(cap); finish('closed'); });
  });
}

const words = (s) => (String(s).toLowerCase().match(/[a-z0-9]+/g) ?? []);
function fidelity(hyp, ref) { // word recall of the reference vocabulary (order-free) — a coarse STT proxy
  const r = words(ref); const h = new Set(words(hyp));
  return +(r.filter((w) => h.has(w)).length / Math.max(1, r.length)).toFixed(3);
}
const transcriptOf = (frames) => frames.filter((f) => f.event === 'transcript.segment').map((f) => f.segment?.text ?? f.segment?.content ?? '').join(' ');
const noteOf = (frames) => { const n = [...frames].reverse().find((f) => f.event === 'note.final'); return n ? (n.narrative || n.summary || (n.narrativeSections ?? []).map((x) => `## ${x.title}\n${x.content ?? ''}`).join('\n\n')) : ''; };
const presummaryOf = (frames) => [...frames].reverse().find((f) => f.event === 'presummary' && f.content)?.content ?? '';
const recall = (facts, text) => { const t = String(text).toLowerCase(); const hit = facts.filter((f) => { const ws = words(f).filter((w) => w.length > 3); return ws.length && ws.filter((w) => t.includes(w)).length / ws.length >= 0.6; }); return { n: facts.length, hit: hit.length, recall: facts.length ? +(hit.length / facts.length).toFixed(2) : null }; };

const report = { runTag, dept: code, wsUrl: WS_URL, regNo, scenarios: {} };
const audio = (l) => path.join(ROOT, 'testdata', 'audio', `${code}-${l}.wav`);
if (which === 'S1' || which === 'all') {
  const r = await encounter({ eventId: `${runTag}-nv1`, visitType: 'new', wav: audio('nv-e1'), label: 'S1-E1' });
  const tr = transcriptOf(r.frames); const note = noteOf(r.frames);
  report.scenarios.S1 = { reason: r.reason, marks: r.marks, audioSeconds: r.audioSeconds, transcript: { ...textStats(tr), fidelity: fidelity(tr, d.encounters_new_visit[0].transcript) }, caseNote: { ...textStats(note), ...recall(d.ground_truth.new_visit_must_include ?? [], note) }, frameTypes: [...new Set(r.frames.map((f) => f.event))], noteAgent: [...r.frames].reverse().find((f) => f.event === 'note.final')?.agentSlug, presummary: textStats(presummaryOf(r.frames)) };
  fs.writeFileSync(path.join(outDir, 'S1-presummary.md'), presummaryOf(r.frames) || '(no presummary content)');
  fs.writeFileSync(path.join(outDir, 'S1-case-note.md'), note || '(no note.final)');
  fs.writeFileSync(path.join(outDir, 'S1-transcript.txt'), tr);
}
if (which === 'S2' || which === 'all') {
  regNo = `UAT${(Date.now() + 1).toString().slice(-8)}`; report.regNoS2 = regNo;
  const e1 = await encounter({ eventId: `${runTag}-rv1`, visitType: 'revisit', wav: audio('rv-e1'), label: 'S2-E1' });
  const e2 = await encounter({ eventId: `${runTag}-rv2`, visitType: 'revisit', wav: audio('rv-e2'), label: 'S2-E2', expectRecap: true });
  const recapFrame = e2.frames.find((f) => f.event === 'encounter.recap');
  const state2 = e2.frames.find((f) => f.event === 'consultation.state');
  const note1 = noteOf(e1.frames); const note2 = noteOf(e2.frames);
  report.scenarios.S2 = {
    E1: { reason: e1.reason, marks: e1.marks, audioSeconds: e1.audioSeconds, transcript: { ...textStats(transcriptOf(e1.frames)), fidelity: fidelity(transcriptOf(e1.frames), d.encounters_revisit[0].transcript) }, note: textStats(note1) },
    E2: { reason: e2.reason, marks: e2.marks, audioSeconds: e2.audioSeconds, launchState: state2?.launchState, recapReceived: !!recapFrame, transcript: { ...textStats(transcriptOf(e2.frames)), fidelity: fidelity(transcriptOf(e2.frames), d.encounters_revisit[1].transcript) }, caseNote: { ...textStats(note2), ...recall(d.ground_truth.revisit_must_include ?? [], note2) } },
  };
  fs.writeFileSync(path.join(outDir, 'S2-E1-recap.md'), (recapFrame ? JSON.stringify(recapFrame, null, 2) + '\n\n' : '') + (note1 || '(no note.final for E1)'));
  fs.writeFileSync(path.join(outDir, 'S2-E2-case-note.md'), note2 || '(no note.final)');
}
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
saveResult(`alaas-e2e/${runTag}.json`, report);
console.log(JSON.stringify(report.scenarios, null, 1).slice(0, 3000));
