---
'@arcaai/vox': major
'@arcaai/vox-node': major
---

Summary request contract (TASK-1127). `POST consultations/:id/summary/async` never read the `transcription` body field, yet answered 201; the gateway now refuses it with a 400 `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED` that names the route that works (`POST consultations/:id/context` with `type: TRANSCRIPT`, `kindKey: transcript`, `content`).

**Breaking** (major: `docs/operations/versioning.md` section 1 counts a removed SDK public export and a gateway request now refused as a MAJOR). `@arcaai/vox-node`: `GenerateSummaryRequest.transcription` is removed from the type (a compile error for a caller that set it; an untyped caller gets the 400). `examples/03-consultation-async.ts` adds the text as a TRANSCRIPT context item first.

`@arcaai/vox`: `generateSummary` / `generateSummaryAsync` no longer send `transcript` or `transcription`; the existing one-time `console.warn` for dropped keys names the context route. Both option fields are marked `@deprecated`.

Gateway behaviour changes: in `manual` summary-trigger mode a note requested on a consultation that is still `OPEN` gets a `CONSULTATION_NOT_STOPPED` message that says capture was never started; a `STOPPED` consultation with no transcript, work note, case note or attachment for its current encounter is a 409 `CONSULTATION_NO_ENCOUNTER_INPUT`; `stop` on an `OPEN` consultation stays a 409 `CONSULTATION_TRANSITION_ILLEGAL`, with a message that says to start first. A text-only note is `open` → `start` (no session) → TRANSCRIPT context item → `stop` → `generateSummary`.
