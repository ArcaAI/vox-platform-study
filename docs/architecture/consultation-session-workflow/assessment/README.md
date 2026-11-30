# Consultation Session Workflow Assessment — a dated codebase audit record

A point-in-time audit (2026-08-15, branch `feat/loop`) of the consultation vertical against the reference workflow in `../dataset.xml` and `../user-stories-and-use-cases.md`.

Last verified: 2026-11-30 against hope-v2@9454ba28f — status only. A sample of 11 findings from `02-conformance-matrix.md` and `05-critical-verification.md` re-checked on 2026-11-30: 2 resolved (A-08 clinician edits now use `updateWithVersion`; A-22 SNOMED/ICD codes are now written), 1 partly resolved (A-06 DNA PHI redaction seam), 1 changed (A-13: the status enum is now `CLOSED_COMPLETE` / `CLOSED_INCOMPLETE`), 4 still open (A-19, A-24, A-25, A-28), 3 not determined. Do not read any finding here as current without checking the code.

This is a point-in-time engineering assessment (status: Review, dated 2026-08-15) of the
consultation vertical — harness/Temporal, live documentation, domains/applications, the gateway,
the Vox SDK, the admin console, and the Python services on the path (stt, nlp, text, guardrail) —
measured against `../dataset.xml` and `../user-stories-and-use-cases.md` by 9 agents in 2 waves
with adversarial verification of the critical findings. It is an engineering assessment of whether
controls exist and function in code, not legal, regulatory, clinical, or compliance guidance, and
its findings are not re-verified or updated by this rewrite — read the documents below for current
detail rather than treating this index as a summary of where the code stands today.

## Layout

| Path | Contents |
|---|---|
| `01-invariant-register.md` | 449 invariants; story-vs-XML conflicts; persona coverage |
| `02-conformance-matrix.md` | Adjudicated findings and verified positives; coverage table |
| `03-compliance-posture.md` | Non-negotiables, control inventory, PHI flow map |
| `04-target-architecture.md` | Generator decision, target design, spec red-team, sequenced remediation plan |
| `05-critical-verification.md` | Adversarial verification of the two most severe findings |
| `evidence/` | The four wave-1 lane reports (`ai-pipeline.md`, `context-model.md`, `orchestration.md`, `surfaces.md`) |

## Related

- `../dataset.xml`, `../user-stories-and-use-cases.md` — the reference documents this assessment measures against
- `../../overview.md` — current platform architecture overview
- `../../../../.claude/rules/03-domain-layer.md`, `../../../../.claude/rules/04-application-services.md`, `../../../../.claude/rules/06-python-services.md` — the layer rules covering the surfaces this assessment audits
