# Heidi Health — competitor research

> Status: research (2026-12-01). Point-in-time competitor research on Heidi Health (heidihealth.com), from public sources, with a code-verified gap check against `hope-v2@fe72ea8f0` (`dev-2.3`). Most Heidi figures are vendor-reported and unaudited. Not authoritative for HOPE code.

## Summary

Heidi (Melbourne) has turned a free, unlimited AI scribe into an "AI Care Partner": cited clinical Q&A (Evidence), patient voice/text agents (Comms), PDF form filling, coding, tasks, and since about 2026-09-29 supervised agents and scheduled Routines (Heidi II). It runs a fine-tuned NVIDIA Parakeet ASR, says it generates notes with its own models distilled from frontier models, deploys per region on AWS (Bedrock plus self-hosted EKS) and Azure, and gates releases with a seven-layer evaluation framework. Its weak points are session and sync reliability, a March 2026 prompt-injection jailbreak in New Zealand emergency departments, and a regulatory status that differs by market. Against `dev-2.3`, HOPE's real gaps are injection hardening, retention limits by default, consent withdrawal that deletes data, and a blocking eval gate; its single-owner capture sessions are a strong foundation that is not yet proven end to end.

## Layout

| Document | What it covers |
|---|---|
| [00-benchmark-report.md](./00-benchmark-report.md) | The synthesised report: features, UX, technology, regulation, 12 prioritised ideas for HOPE, risks and lessons. Start here |
| [01-capabilities-features.md](./01-capabilities-features.md) | Detailed notes: capture surfaces, languages, templates, post-consult outputs, integrations (50+ EHRs, SMART on FHIR, widget/API), Evidence, Comms, Heidi II, pricing tiers |
| [02-ux-ui.md](./02-ux-ui.md) | Detailed notes: session flow, Heidi II layout, multi-device handoff, personalisation, visual language, user sentiment (App Store, Trustpilot, G2) |
| [03-technology-security-compliance.md](./03-technology-security-compliance.md) | Detailed notes: AI stack, ASR fine-tune numbers, evaluation framework, hosting and residency, retention and training use, certifications, clinical safety (DCB0129/0160, MHRA, TGA), integration tech, engineering signals |
| [04-market-peers-best-practices.md](./04-market-peers-best-practices.md) | Detailed notes: funding and scale, pricing and growth tactics, peers (Abridge, Microsoft Dragon Copilot, Ambience, Nabla, Tortus, …), category best practices and evidence, risks and regulator guidance |
| [05-hope-gap-verification-dev-2.3.md](./05-hope-gap-verification-dev-2.3.md) | Each of the 12 ideas checked against `dev-2.3` with `path:line` evidence, verdicts and a revised priority |

Each note file (01–04) is organised per question as **Takeaway → Cited Findings → Inferences → Gaps**, with a source URL on every finding.

## Top ideas for HOPE (after verification)

1. Prompt-injection hardening and a standing red-team suite — the guard model misses most injections today (`docs/architecture/guardrail-model-policy.md:76`).
2. Retention defaults and stored-audio encryption — audio is kept forever unless an admin sets a limit.
3. Consent withdrawal that stops capture and deletes data — builds on `ConsentGrant` and `@RequiresConsent`.
4. A blocking eval gate with clinician-checked labels — builds on the harness eval and the note-safety gate.
5. Regulatory-class and region gating of features.
6. A procurement-ready trust pack (subprocessors, DPIA, hazard log, `SECURITY.md`, ISO 42001 plan).

Full list and evidence: [00-benchmark-report.md](./00-benchmark-report.md) and [05-hope-gap-verification-dev-2.3.md](./05-hope-gap-verification-dev-2.3.md).

## How this was produced

- **2026-12-01, research:** four parallel web-research passes (features; UX/UI; technology, security and compliance; market, peers and best practices), each writing cited notes (01–04). One synthesis pass wrote the report (00).
- **2026-12-01, verification:** three read-only code scouts audited the 12 ideas against `dev-2.3`; the deciding rows were then re-read in code by hand (05).
- **2026-12-02, correction:** a review of the GitHub pull request found claims in 05 that the code contradicts; 05 and this index were corrected.
- Sources: Heidi's website, changelog, help centre, pricing, trust centre and blog; AWS re:Invent 2025 and HLTH interviews; Business Wire, Fierce Healthcare, HIT Consultant, ODT and other press; KLAS, PHTI, NEJM AI and PMC studies; MHRA, TGA, AHPRA and ACSQHC guidance; App Store, Trustpilot and G2 reviews; competitor blogs (flagged as non-neutral).

## Caveats and open gaps

- Almost every accuracy, scale and data-handling figure is Heidi's own claim. No peer-reviewed clinical study by Heidi was found; the CEO cites an unpublished trial. One academic speech-recognition comparison that includes Heidi (King's College London) was found but not reviewed (03).
- Prices: Heidi publishes none. Third-party figures conflict (Clinician about US$110–150, Practice about US$180 per user per month in 2026).
- Series C: HIT Consultant and Fierce report US$100M equity at US$900M plus US$240M non-dilutive (2026-09-22). Australian press reports the same in AUD.
- Not found: Heidi's current LLM vendor or base model, its pseudonymisation before model calls, Google Cloud processing regions, audit-log and SCIM details, an EU AI Act statement, the template syntax and specialty list, first-hand Reddit/YouTube material, brand colours and typography, an accessibility statement.
- The TGA review that followed the March 2026 jailbreak had no public outcome at the time of writing.
- Gap verdicts in 05 marked *unverified* rest on file names or a design doc and need a code read before ticketing.

## Related

- [`../clinical-harness/01-ambient-clinical-documentation.md`](../clinical-harness/01-ambient-clinical-documentation.md) — scribe accuracy, omissions, clinician UX and regulation (2026-06)
- [`../clinical-harness/03-medical-ai-evaluation-guardrails-governance.md`](../clinical-harness/03-medical-ai-evaluation-guardrails-governance.md) — eval tooling, LLM-as-judge, guardrails, HITL
- [`../../architecture/guardrail-model-policy.md`](../../architecture/guardrail-model-policy.md) — guard-model bars and current gaps
- [`../../architecture/consultation-session-workflow/assessment/03-compliance-posture.md`](../../architecture/consultation-session-workflow/assessment/03-compliance-posture.md) — compliance posture (from August 2026; its consent and retention rows are stale, see 05 §3 and §8)
