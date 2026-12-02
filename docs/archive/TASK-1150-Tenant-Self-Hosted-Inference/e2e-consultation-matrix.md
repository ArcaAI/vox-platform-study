# Realistic consultation e2e, TASK-1150 NOT RUN flows

Run 2026-11-05, 05:38 to 06:15 UTC. Dev cluster, gateway `0.0.0-dev-2-3.c1d76597`, tenant ArcaAI UAT. Real ALaaS web UI in headless Chromium, real local broker, real ASR, `gemma-4-e2b-it-qat`, real guardrail. Stubbed: hospital EMR and the mmr_agent audio helper. Audio is macOS `say`, voices Rishi, Aman, Tara, streamed in real time. All patients synthetic.

## Summary

The workflow itself passed: pause and resume, mic switching, case notes, whole regenerate, edit, sign-off, revisit with results.
The clinical content failed: the notes are not signable as written, and sign-off is gated only by acknowledging notices.
Three further defects: the pre-summary shows invented weights, finding feedback always fails, a signed note can be edited in ALaaS.
NOT RUN: admin console and `GET admin/inference-attempts`, because the browser pane is signed out. Attempts were checked read-only in the database instead.

## Encounters

| Id | Patient | Scenario | Audio | Consultation | Final state |
|---|---|---|---|---|---|
| P1 | `SYNA7563043` | New visit, review flows | 5:36 | `01a1aa3e-314e-780a-992a-4189694ba69f` | CLOSED_COMPLETE |
| P3 | `SYNC8292480` | Same script, clean rerun | 5:36 | `01a1aa49-4d8e-7d8e-af4d-ddc88d444ff0` | CLOSED_COMPLETE |
| P2 E1, E2 | `SYNB7563043` | Revisit, then same-day return with results | 1:48, 1:44 | `01a1aa4d-cfae-75e9-affe-685510986fec` | CLOSED_COMPLETE |
| P2 third launch | `SYNB7563043` | Launch after sign-off | none | `01a1aa54-4f38-7063-aa55-8f58fd2f74d2` | OPEN, left behind |

**P1 is contaminated, by my harness.** A hung shell command of mine ran late and opened a second window on P1 at 05:51:13, mid-recording. P1's duplicate segments and its N/A department row come from that, so neither is a defect. P3 repeats the same audio with one window: 312 finals, 0 duplicates, department and consultant filled. P1 and P3 produced the same 312 segment count and the same 0.845 recall. P1's regenerate, edit, sign and reopen steps ran after the stray window was closed.

## Matrix

| Capability | Step | Result | Evidence |
|---|---|---|---|
| Multi-minute encounter | P3, 5:36 of audio, 3,359 frames | PASS | `recordingCursorMs` 335900 |
| Turn-taking, mic switching | 44 switches, Doctor and Patient mics, attendant on the patient mic | PASS | `mic.hint` uplinks, segments labelled `mic_1`, `mic_2`, "Mic changed" markers on screen |
| History | Diabetes, hypertension, surgery | FAIL | Hypertension duration lost or misattributed; gallbladder "20.50" (P1), "2020 at age 50" (P3); spoken year 2015 |
| Allergies | Penicillin retracted, sulfa confirmed | FAIL | "No penicillin allergy" kept; sulfa written as "alkaline substance" (D-2) |
| Medication changes | Stop ibuprofen, stop amlodipine, start telmisartan, metformin unchanged, furosemide, paracetamol | FAIL | Telmisartan absent; metformin "increase" and "once a month" (P3); furosemide and paracetamol removed by grounding (D-2) |
| Negations | No chest pain, fainting, orthopnoea, smoking | FAIL | Not recorded in P3 v1; P1 regenerate v3 says "new chest pain" (D-2) |
| Corrections | Hypertension 6 to 9 years, allergy, metformin reversal | FAIL | Allergy retraction partly kept; metformin reversal lost |
| Clinic vitals | EMR vitals at open | PASS with notes | 138/86, RR, Temp, SpO2, Wt shown as clinic values. P1 v1 wrongly called them "an earlier record" |
| Spoken vitals | 152/94, pulse 88, SpO2 96, 71 kg | FAIL | "BP 150/94", "HR 808 bpm" in the note and recorded facts; SpO2 correct |
| Pre-summary button | Generate before start | FAIL | 6 to 8 s, but invented weights on screen (D-1) |
| Pause, resume | Pause 31 to 34 s, then resume | PASS | `capture.pause`, `pause_recording`, PAUSED then RECORDING, "Recording paused." banner, speech after resume transcribed |
| Mid-session context | 2 case notes during the pause | PASS with notes | 2 rows `ATTACHMENT, CASE_NOTE, READY`, encounter 1. Glucose log reached the note, ECG and BP diary did not (D-6) |
| Mid-session file attachment | Binary file | NOT RUN | ALaaS has no in-session file upload |
| Live note | Sections during recording | PASS | `summary.snapshot` and `section.patch` frames, 29 and 12 on P3 |
| Note after stop | P3 111 s, P2 E1 73 s, P2 E2 60 s | PASS | Review phase, 0 error frames, 0 page errors |
| Reload in review | Page reload | PASS | Note restored in about 8 s |
| Section regenerate | `generate` with SECTION `plan_of_care` over the socket | PASS on the wire, FAIL in UI | Only Plan of Care text changed, v2, 21 s; no button on a healthy note (D-5) |
| Whole regenerate | Regenerate button | PASS, content worse | v3, 61 s; introduced "new chest pain" |
| Edit | Click note, type, Save draft | PASS | HOPE v4, `changeSource` feedback, toast "Draft saved as version v4." |
| Versions tab | Read after save | PASS | v4 listed, draft not signed |
| Transcript correction | Edit line | PASS | `correction.ack` ok, segment item v2 |
| Note feedback | Thumbs down with reason, thumbs up after sign | PASS with notes | Rows in `ConsultationFeedback`; targets v3 while v4 was on screen (D-7) |
| Finding feedback | Thumbs on a key finding | FAIL | `FEEDBACK_INVALID` on P1 and clean P3 (D-3) |
| Safety gate on sign | Sign with notices open | PASS | Yes disabled: "Acknowledge the 5 open safety checks before you sign." |
| Sign-off | Acknowledge, Sign to EMR, Yes | PASS | P1, P2, P3: APPROVED then CLOSED_COMPLETE, one EMR post each, approval row on P1 |
| Save and sign | Edit then Save and sign | PASS | P3: the edit reached the EMR post text |
| Signed read-only, main screen | Click note after sign | PASS | No editor opens, Start hidden, launch state `signed` |
| Signed read-only, AI summaries | Edit a signed version | FAIL | Save accepted locally (D-4) |
| Reopen | `reopen` on signed P1 | PASS as refusal | `REOPEN_NOT_ALLOWED`, dialog shown. A successful reopen needs a policy change: NOT RUN |
| Auto-closed Continue | | NOT RUN | Needs an auto-closed consultation |
| Revisit with prior dated records | P2 E1 | PASS with notes | Launch state `revisit`, earlier records cited. Stale "Follow up in six months" in the plan |
| Same-day return with results | P2 E2 | PASS with notes | Encounter 2 on the same consultation, recap frame, both encounters cited, results 212, 1.1, 72, 85 in the note. Metformin garbled as empagliflozin (D-2) |
| Launch after sign-off | P2 third launch | PASS | New consultation, `parentConsultationId` = P2 |
| ALaaS UI rows | AI summaries list and view | PASS | P3 row: General Medicine, consultant, snippet, View. Signed and closed stamp shown |
| Admin console | | NOT RUN | Pane signed out, `/api/auth/session` 401 through 06:14 |
| `GET admin/inference-attempts` | | NOT RUN | Same. Database check below, not the route |
| Tenant STT, local to cloud fallback, TTS | | Out of scope | As briefed |

## Monitoring

- **Attempts, read-only database query, UAT since 05:40:** 1,086 rows, all `ok`, tier 1, `primary`. Text 57 rows, 290,561 in, 40,113 out. NLP 1,025. STT 4. No fallback fired.
- **Workflow runs:** 5 COMPLETED, 3 CANCELED, 1 RUNNING, which belongs to the OPEN third launch.
- **Logs, about 06:06, last 25 minutes:** no matching error lines in `hope-api` or `hope-harness-worker`.
- **Guardrail, about 06:10:** 118 ALLOW, 19 WARN, 0 BLOCK. Notices were generic: "A safety check flagged this content", categories such as `regulated_advice`, `misinformation`, `card_cvv`.
- **ASR, P3:** word recall 0.845. 91 of 312 final segments contain Malayalam script with language mode English.

## Defects

**D-1, High. The pre-summary shows weights from the prompt's example.**
Reproducer: P3, prior notes contain no weight, press Generate pre-summary.
Evidence: panel shows "Weight 75.5 kg on 23-Jun-2026, 70.4 kg on 11-Aug-2026". Neither value is in the uplink `open` or the fixture; both are in the pre-summary prompt.
Suspect: the example in `packages/database/src/prisma/db_main/seed/07b-arcaai-clinical-content.ts:71`, also `seed/30-arcaai-uat-content.generated.ts:616` and `:823`.

**D-2, High. Notes misstate allergy, medication, vitals and negation.**
Reproducer: voice `p1-e1` and `p1-e1b`, read the note.

| Said | Transcript | Note |
|---|---|---|
| Sulfa allergy | "alkaline", "science sulfur" | "Allergic to alkaline substance" |
| BP 152/94 | "1502/94" | "BP 150/94" |
| Pulse 88 | "808" | "HR 808 bpm", unflagged as impossible |
| No chest pain | "New Chest", "Pain, Pain, Pain" | P1 v3: "reports new chest pain" |
| Telmisartan 40 mg | Malayalam script, "Satan" | Absent |
| Father had a heart attack | not checked | "Patient's friend's father" |
| Metformin unchanged | fragments | "Increase Metformin" (P3), "500.5%" (P1 v3) |
| Metformin 500 mg, P2 E2 | "in form in" | "Empagliflozin in form in 500mg/g" |
| Ibuprofen for two months | not checked | "on May 19th" |

Most of this starts at ASR, and synthetic Indian-English voices at 165 wpm may be harder than real speech, so recall here does not measure real clinics. Two parts are not ASR: `HR 808` passes with no range check, and the coverage report accepted 808 as "this visit's pulse". P2 E1 also lost the aspirin bleed to "Allergy noted from the aspirin problem" and wrote "Today's vital reading … was 8.8". Related to F-41 in TASK-1118.
Suspect: STT agent `uat-realtime-scribe` for script and words; recorded-facts vitals compilation for the missing range check. File not traced.

**D-3, Medium. Thumbs on a key finding always fail.**
Reproducer: in review, press Good on any finding. Ack is `ok:false, FEEDBACK_INVALID`; screen says "That feedback could not be saved."
Evidence: `entityRef` sent is `hope:0:SIGN_SYMPTOM:swelling`; broker logs HOPE's "feedback target was not found".
Suspect: ALaaS `apps/web_ui/src/restoredNoteExtras.js:71` builds a derived key; `packages/applications/src/services/consultation/feedback/consultation-feedback.service.ts:370` looks it up as a NamedEntity id.

**D-4, Medium. A signed note can be edited and saved in ALaaS.**
Reproducer: sign, open AI summaries, View, Edit, Save draft.
Evidence: `update_summary_by_session` 201, toast "Summary saved to ALaaS database successfully!", view then shows v6 with the edit and an active Sign to EMR under "Signed & closed". HOPE is unchanged: latest version 5, CLOSED_COMPLETE. So ALaaS and the signed record now differ.
Suspect: `apps/web_ui/components/SummaryVersions.jsx:575` passes `readOnly={false}`; no closed check found around `update_summary_by_session`. Tested on the older broker build, see Environment.

**D-5, Medium. Section regenerate has no control on a healthy note.**
The button exists only for a truncated section (`components/agentic/GeneratedSection.jsx:257`). Over the socket it works, but the new `note.final` changes `documentKey` from `uat_gen_new_visit` to `summary` and section keys from `plan_of_care` to `plan-of-care`. Whether a second regenerate with the old key works was not tested.

**D-6, Low. A case note reaches the prompt but not the note.**
`note.context` reports `allIncluded: true`, yet the ECG note and the BP diary figure never appear; only the glucose log does.

**D-7, Low. Note feedback targets an old version.**
After Save draft to v4, thumbs were sent for v3. Suspect `hooks/useClinicalLogic.js:3476`, built from the final note.

**D-8, Low. The signed version number changes on reload.**
Screen says "Signed · v4", then v5 after reload. v5 is the attestation row. Same text length, confusing label.

**Observation, not a defect yet.** The case-note composer sits in Workspace, which the menu shows through the support tools; this run used `role=admin`, so a plain clinician's access was not tested. P3's player shows 3:40 against 5:36 recorded, possibly because my stub sends one mic at a time. Not confirmed.

## Environment notes

- **The broker build is older than its source.** `dist` is from 2026-11-04 10:57, the controller source commit from 11:52. `/summary/emr-post` is missing from `dist`, so the 404 per encounter comes from that, not from a stubbed EMR as the TASK-1150 README says. EMR post status was therefore not recorded in this run.
- I did not rebuild it, because that is the owner's primary ALaaS checkout.

## Test data left on the cluster

- 4 consultations listed above, with transcripts, notes, versions and audio. `01a1aa54-…` stays OPEN with a RUNNING workflow; my close attempt in the UI did not change it.
- 2 case-note attachments each on P1 and P3, 1 on P2 E2. Feedback rows and one transcript correction on P1.
- 14 or more guardrail notices, some OPEN.
- Local only: ALaaS `alaas-uat-pg` rows for these sessions, including the post-sign v6 on P1.
- No settings, models, deployments or restarts were touched. Broker and web UI were stopped. The pane is left on the login page, no working tenant changed.

Evidence: shared notes folder `consultation-e2e-evidence/`. Note text was read from ALaaS frames; no PHI was decrypted.
