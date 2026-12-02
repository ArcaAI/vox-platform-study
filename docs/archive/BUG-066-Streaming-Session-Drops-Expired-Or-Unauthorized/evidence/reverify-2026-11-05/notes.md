# BUG-066 re-verify, 2026-11-05 (build ddcbf4dce / dev-ddcbf4dc)
Tenant: ArcaAI UAT (01a19875-be86-7b6d-a38a-0bba2d846d90), tenant-admin login via harness ta.mjs. Agent: tenant default (`realtime-transcription`, whisper.cpp ML/EN), languageMode `en`. Audio: harness testdata GEN-nv-e1.wav (synthetic), 80 ms real-time frames. Script: stream66.script.mjs.txt (tickets never logged). External ref: zz-reverify-66-a / -b (script label only; the stream API has no external-ref field).
Served policy: reconnectPolicy {maxAttempts 5, baseDelayMs 1000, maxDelayMs 15000, resumeGraceMs 15000}. Ticket lifetime: 29.98 s (single use).

## A. Interruption resumed inside grace, session crosses ticket TTL: PASS
Session 01a1ab8b-c84e-743e-8b7b-033c6bcfed87 (job 01a1ab8b-c88e-72d7-afda-90782b770eaa).
- 11:50:27.2Z created; streamed 38 s (original ticket long past its 30 s life), 62 transcripts.
- 11:51:05.387Z socket terminate (close 1006). 11:51:08.660Z refresh-ticket 200 (3.3 s after drop), new ticket life 29.99 s.
- 11:51:08.86Z reconnected, `resumed fromSeq 63`, streamed 45 s more: 72 new transcripts (total 135, 34 finals), 0 error frames, no 4401.
- 11:51:53.8Z stop -> finalizing -> closed; job COMPLETED. Loki: "reconnected within grace window" 11:51:08.877Z.
Total session 86 s, so it crossed the 30 s ticket lifetime and used a refreshed ticket. Longer (several minute) sessions not run.

## B. Ended past grace, finalizes cleanly: PASS
Session 01a1ab8b-02d5-7dc6-a049-f3f00617ea1a (job 01a1ab8b-1dfe-7cdf-b6e1-e0524314909d).
- Streamed 8 s (11 transcripts), terminate at 11:49:51.747Z, no reconnect.
- Loki: finalized reason "grace window expired" 11:50:06.851Z (15.1 s after drop). refresh-ticket at +22.2 s -> 404 (definitive). Job COMPLETED, no error.

## Not covered
Browser console bundle (reconnect UI copy) not exercised (Browser pane not allowed). Result is gateway-level with a raw WS client, same level as TASK-1112.
Residue: two COMPLETED jobs above, no other changes. Raw run data: scenario-A.json, scenario-B.json.
