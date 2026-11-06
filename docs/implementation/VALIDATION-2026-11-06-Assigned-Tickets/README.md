# Validation of assigned tickets on dev, 2026-11-06

Build `dev-16723c51` on `admin.taphuynh.dev`. Tenants ArcaAI UAT and ArcaAI, synthetic patients `VAL-1106-*` only.
Out of scope by owner: #89, #60, #67, #65, #64, #62.

Method limits: the browser pane blocks the microphone. Most live sessions used an injected silent stream with transcripts posted through the context API; the follow-up investigation below used real speech from HOPE's TTS through capture and STT. ALaaSv3 was not run (not started locally).

| # | Result | Evidence and gaps |
|---|---|---|
| 101 | Pass on dev | Socket opened to `wss://api-dev.taphuynh.dev/ws/stt/stream`; runtime config carries the origin. On-prem site not tested. Startup log still open. |
| 103 | Pass for Stop and refresh; editing open | Recording reached 16:45 under impersonation, `recording/stop` 200, `auth/impersonate` renewal 200 (11, 12). Transcript survived reload (02). No transcript edit control found; only Add detail and Edit note. |
| 68 | Partial | Pasted note lands on the opened consultation; pre-summary correct on Hematology (10); note includes the new transcript. Note accuracy defects below. |
| 9 | Pass on text path | Generate note offered on the revisit, gone on a signed visit, revisit gets its own note (03). |
| 69 | Pass | Checkboxes, removable badges, limit of 5 (04). Revisit opened with two selected; how both feed a pre-summary not tested. |
| 25 | Pass | No context shows "Nothing to summarise", no live data in the card (13). |
| 59 | Partial | History shows date and Unedited, not v1 per generation; version history still shows v1 for a new report. By design a version counts manual edits, which differs from the reporter's expected v2, v3. Edit path not run. |
| 63 | Partial | V2 narrative: abbreviation low, clean text. V3: clean text, abbreviation high is correct, inline slash labs not reported. V1 table not run. Likely the seeded settings are not on the cluster (a deploy does not reseed). |
| 97 | Pass for scope | Custom endpoints for Text, STT, TTS present (08, 09). Embeddings and Vector store stay out by owner decision. |
| 99 | Pass for UI | Cloud provider tab in Register model, cloud rows listed (06, 07). No model was registered. |
| 100 | Partial | Separate custom endpoints, No key option, existing endpoint test reachable with 418 models (08, 09). Keyless runtime and side-by-side inference not run. |
| 32 | Earlier pass, not rerun | Proven live 2026-11-06 by the #32 session on the Resolve preview; no real note generated then. Follow-up template selected on revisits here. |
| 24 | Not tested | Needs a real password login as a new tenant user, which must be done by a person on this host. |

Closed-ticket spot checks: #26 one Start button; #31 DNA job stream completed; #22 navigation stayed through tenant selection and impersonation. #17 and #10 not exercised.

## New findings

1. **Note accuracy: corrected by the follow-up below.** The failures first reported came from typed transcripts, which build no fact ledger. See Note accuracy investigation.
2. **UAT workflows fail from the console.** `uat-neur-consultation` runs end FAILED `OUTPUT_INVALID`: "'encounter' is a required property" at `core.trigger`. The console does not send `encounter`; pre-summary never appears on that tenant.
3. **Scribe full reload can hang on the skeleton.** Under impersonation one reload stayed on the skeleton for over 65 s; others took about 15 to 30 s. `features/effective` returns 403 there. Sidebar navigation loaded in seconds. Cause not confirmed.
4. **Silent Generate failure.** Generate note before capture returned 409 `CONSULTATION_NOT_STOPPED` and no message was visible 20 s later.
5. **Status chip** shows Open for a few seconds after Stop while the API says STOPPED.
6. Coverage warning "was not checked" on UAT notes.

## Note accuracy investigation

| Run | Ledger | Result |
|---|---|---|
| Typed transcript, Hematology and UAT | None, by design: no segments | Facts dropped and mislabelled |
| Real speech, new visit `VAL-1106-K` | Built, 7 facts | Correct: Hb 11.2 cited, plan and 8-week repeat kept |
| Real speech, linked revisit, Stop with no speech then Start | Never built | Today's knee swelling, headaches, platelets 210, rest and ice all missing; "Coverage was not checked" shown |

Root cause of the missing ledger (confirmed by one run, logs and code; fix not tested):
- Start after Stop reuses the encounter (`currentEncounterSeq` stayed 1).
- `claimEncounterStopped` is SET NX per consultation and encounter, 24 h (`transcript-record.keys.ts:47`, `consultation-lifecycle.service.ts:708`). The empty first Stop used it; `FactLedgerListener.onEncounterStopped` then found no digest and returned (`fact-ledger.listener.ts:40`). The second Stop emitted nothing.
- `staleLedgerEncounters` skips encounters with no ledger (`fact-ledger.service.ts:163`), so the rebuild and context triggers cannot rescue it.
- The composer waited, then logged "Fact ledger not current after the wait", `ledgerJobWaited:false`, `rendered: verbatim`.

Separate gap, by design: only some kinds are critical (`fact-ledger.schema.ts:39-56`). Complaints, and results without a word such as "low", are outside coverage. Hb 11.2 was `critical:false`, and the extractor left `numbers` empty. The 2026-11-05 revisit dropped a knee complaint with no warning this way (model `gemma-4-e2b-it-qat`).

Other observations:
- The `VAL-1106-J` 403 on stop was a test artifact: Stop waits up to 45 s to drain when no speech arrived, and impersonation was dropped during that wait.
- The transcript panel kept the previous visit's lines while recording the revisit. Stored segments were correct. Same patient here; not tested across patients.
- `recordingEndMs` stayed 4878 after the second Stop.

Fix made, uncommitted: `start` releases the claim when recording resumes on an encounter with no segments (`consultation-lifecycle.service.ts`). Widening `staleLedgerEncounters` was rejected because its triggers fire during recording. Live retest not run. Decide separately whether complaints and numeric results join coverage.

## Test data left behind

ArcaAI UAT: `VAL-1106-A` (three consultations, two signed), two DNA reports on `auto_2c72a572cf8e021d`. ArcaAI: `VAL-1106-H`, `VAL-1106-J`, `VAL-1106-K` (visit signed, revisit `01a1af2c-ea15-7358-8396-4ad794457016` unsigned).
