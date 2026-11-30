# Agent Studio — NEPH pre-summary (UI test, 3 Nephrology notes, revisit)

- Run `01a1989f-29a3-7cae-93c0-40ed61d61e27` — started from Agent Studio "Run" (live v1, `runKind=test`), `POST /agents/uat-neph-pre-summary/runs` → 202.
- Server: status COMPLETED, durationMs 36,463 (19:38:50 → 19:39:26 UTC). The console polled `GET …/runs/:id` and `…/result` (200) but the panel stayed "Pending / Not started" with 0 events after "live trace unavailable" + Retry (F-15).
- Output: 7/7 headings, 1 placeholder-free, BUT manual review found:
  1. **Fabricated trend**: "eGFR decreased from 5.9 to 20 mL/min/1.73m2" — 5.9 is the repeat potassium (mmol/L) from 2026-06-18; true eGFR series is 22 (Sep) → 20 (Oct). Wrong value AND direction.
  2. **Misfiled history**: "Family History: Known T2DM since 2012; HTN since 2010" — these are the patient's own conditions.
  3. **Date errors**: potassium 5.4 dated 2026-11-02 (the vitals date) instead of the test date 2026-10-28; medications from the 2026-09-02 note tagged "(recorded 2026-10-30)".
  4. Telmisartan STOPPED for hyperkalaemia (2026-06-18) — the key medication change — is absent.
- Verdict: structure correct, clinical accuracy NOT acceptable without review (model: lms-gemma-4-e2b-it-qat).
