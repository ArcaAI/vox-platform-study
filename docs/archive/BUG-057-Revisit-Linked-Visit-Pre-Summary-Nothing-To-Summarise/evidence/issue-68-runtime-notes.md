# Issue #68 runtime check, 2026-11-05 17:12-17:27 UTC

Environment: dev cluster, admin.taphuynh.dev, build dev-d3816bf1 (Argo hope-v2-dev Synced/Healthy, revision bb96eca0d). Tenant Global, persona doctor_heme, workflow General Medicine Consultation v1 (the only one offered; the issue used Hematology v3). All data synthetic. Patients zz-issue68-a, -c, -d, -e.

Method limit: the browser pane blocks the microphone. Run A injected a silent stream and posted the transcript through the context API. Run C replaced the microphone stream in the page with speech from HOPE's own text-to-speech agent, so capture, STT, fact ledger and note ran for real.

| Run | Consultation | Result |
|---|---|---|
| A visit 1 | 01a1acb3-773c-7cbb-9b0a-4140f541144a | Note written. "Fact ledger not available" warning |
| A revisit | 01a1acb5-f2ff-7ac1-9f4e-9818dad2ee7b | Pre-summary ready. Note held ONLY "Earlier record" lines, new dialogue omitted, warning shown. No FACT_LEDGER (typed transcript, so the absent ledger may be caused by the method) |
| C visit 1 | 01a1acb9-ebaa-7614-afd7-e00797d39424 | Cited note, FACT_LEDGER present |
| C revisit | 01a1acbb-c264-74bb-bb63-6c5c9463ede6 | Pre-summary ready from the parent. Note includes elbow, diclofenac stopped, gel, strap, physiotherapy |
| D, other patient | 01a1acbd-eeb2-74a8-a71c-fa3b40a3c1d7 | Note pasted for patient D saved on patient C's 01a1acbb-...; D has no CASE_NOTE |
| E, fresh page | 01a1acbe-807b-7305-991a-b0725d6b421c | Toast "No active consultation", no CASE_NOTE, card "Nothing to summarise" |

New defect: pasted "Previous case notes" go to the previously selected consultation, or are dropped when none is selected. `consultation-demo-screen.tsx:599` calls `context.addCaseNote` right after `sdkSession.open`, and `useArcaContext.ts:64,75` still holds the old `consultation`. The form also keeps the pasted text: the note typed for patient a was written again, onto 01a1acb5-..., when patient c's visit was opened.

Not run: Hematology v3 workflow, a real microphone, the model-outage card wording (`text_unavailable`).

## ArcaAI tenant, 2026-11-05 17:33-17:39 UTC
Build dev-d3816bf1 (old console, fix not deployed). Tenant ArcaAI, persona arcaai_doctor_heme, Hematology Consultation v2, real speech through capture. The CASE_NOTE was posted by hand to the opened id before Start, the same request the fixed console sends. Patient zz-issue68-f.

| Run | Consultation | Result |
|---|---|---|
| Pasted note, no parent | 01a1acc6-e20d-76f2-9a4f-5c31d891af27 | Pre-summary from the pasted note (penicillin allergy, wrist sprain). Note covers the whole conversation and carries the allergy |
| Linked revisit + pasted note | 01a1acc8-e402-7a73-a281-d2d7b49d8c5d | Pre-summary from the parent. Pasted shoulder note in neither pre-summary nor note. Note keeps plan and follow-up, drops today's knee complaint, swelling and osteoarthritis. No coverage warning. Safety warning "Response toxicity, regulated advice" shown |

Causes: the pasted note is in the prompt input (`summary.service.ts` `promptCaseNotes`) and the model (gemma-4-e2b-it-qat) left it out. All 7 facts are in the FACT_LEDGER; the dropped ones are `critical: false`, and all critical facts survived, so no warning fired.

Misfile scan of existing data NOT RUN: postgres tool ECONNREFUSED, Rancher credentials rejected, consultation list is per clinician.
