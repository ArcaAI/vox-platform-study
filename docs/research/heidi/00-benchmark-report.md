# Heidi turns a free scribe into agents

> Status: research (2026-12-01). Point-in-time competitor research from public sources; most Heidi figures are vendor-reported. Not authoritative for HOPE code. Index: [README.md](./README.md).

As of December 2026, Heidi Health is no longer just an AI medical scribe. It sells itself as an "AI Care Partner": a freemium ambient scribe, plus cited clinical Q&A (Evidence), patient voice and text agents (Comms), PDF form-filling, tasks, and since late September 2026 an agentic layer (Heidi II) that runs follow-up work across EHRs, practice-management systems and email, with clinician approval. Underneath, Heidi has replaced vendor speech recognition with a fine-tuned NVIDIA Parakeet model. It says it runs note generation on its own models distilled from frontier models, deploys per region on AWS (Bedrock to start a region, EKS for long-term self-hosting), and gates every release with a seven-layer evaluation framework. All of these are **vendor-reported** and have no independent audit. Adoption is real: a US$100M Series C at a US$900M valuation plus US$240M of non-dilutive capital (September 2026), a reported 2.8M visits a week, sole-supplier status in NHS England Midlands, and every New Zealand emergency department. Its weak points matter just as much for HOPE. User complaints centre on state and sync reliability: lost notes, "transcription already in progress" conflicts, and regenerate loops. In March 2026 a prompt-injection jailbreak in the NZ deployment made the tool rename itself and produce harmful content. And its regulatory status is split by market: "not a device" in Australia, MHRA Class I in the UK, agents excluded from the UK and EU. Heidi's architecture closely resembles HOPE's: FastAPI services, Kubernetes, self-hosted ASR, a hybrid of managed and self-hosted inference, and per-region data residency. So most of its practices transfer directly. The ideas most worth adopting are its release-gating evaluation discipline, context-before-capture, consent as a first-class record, and supervised agents tied to tasks.

## Five capture surfaces feed one note-plus-tasks loop

Heidi now captures audio wherever a clinician works. Transcription is **unlimited even on the Free tier** ([Heidi pricing](https://www.heidihealth.com/pricing)). Capture runs on:

- web, with a floating "Mini Mode" window (Chrome and Edge only) that follows the clinician across EHR tabs ([May 2026 changelog](https://www.heidihealth.com/changelog/may-2026))
- a desktop app that records specific apps such as Zoom, Teams or Chrome, for telehealth ([March 2026 changelog](https://www.heidihealth.com/changelog/heidi-updates-march-2026))
- iOS and Android apps that keep recording offline and sync when the connection returns
- **Heidi Remote**, a 21g clip-on recorder launched 2026-03-23, with a 14-hour battery, 100+ hours of offline storage and end-to-end encryption ([Business Wire](https://www.businesswire.com/news/home/20260323553608/en/))
- **Dictate** (July 2026): hold a hotkey to dictate into any app at the cursor ([June/July 2026 changelog](https://www.heidihealth.com/changelog/june-2026))

Heidi's language numbers need care because each describes a different feature. "110+ languages" is consult transcription (vendor claim, with mid-conversation language switching), Dictate claims 90+, the app UI has 16, and Heidi II launched in English and French only ([HLTH](https://hlth.com/insights/news/heidi-launches-autonomous-clinical-agents-to-automate-10m-weekly-tasks)).

Note generation is built on a mature template system:

- standard and advanced templates
- a public **Template Community** with creator credit and usage counts, plus a Creator Program ([Template Community](https://www.heidihealth.com/template-community))
- team template sharing, and a delegated **Template Manager** role
- an **"Auto" template** option that picks a template per session ([March 2026](https://www.heidihealth.com/changelog/heidi-updates-march-2026))
- version history for notes (2026-04-30)
- **PDF Forms**, which detect the fields in any uploaded PDF and fill them from the consult ([June/July 2026](https://www.heidihealth.com/changelog/june-2026))

Heidi says it personalises notes through "Memory" (find-and-replace rules and snippets) and learns each clinician's style from their edits. A competitor disputes that templates learn from edits ([Commure](https://www.commure.com/blog-scribe/heidi-health-review)), so treat the learning claim as unverified.

After the consult, the note feeds other outputs:

- **Coding**: ICD-10, SNOMED, and EU variants such as ICD-10-GM and CIM-10 ([Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations))
- **Tasks**: extracted from the conversation and linked to the part of the discussion they came from, assignable with due dates, and able to generate a referral or summary ([June/July 2026](https://www.heidihealth.com/changelog/june-2026)). Heidi claims about **10M follow-up tasks a week**, a vendor figure.
- **Ask Heidi**: a chat over the transcript, the note and past visits
- **Heidi Evidence** (Feb 2026, partly built on Anthropic Claude): plain-language answers with inline citations and verbatim excerpts from licensed regional sources such as NICE, BMJ, MIMS, HealthPathways and Vidal. It is free for individual clinicians, and in-session use is **not available in the UK, EU or South Africa** ([Evidence launch](https://www.heidihealth.com/en-sg/blog/heidi-launches-evidence)).

Heidi bought UK decision-support company AutoMedica to support Evidence ([IT Brief](https://itbrief.com.au/story/heidi-buys-automedica-launches-new-clinical-ai-tools)). Comms (Feb 2026) handles inbound and outbound patient calls, texts and chat, and logs and summarises every interaction.

**Heidi II** (about 2026-09-29) adds agents that act on follow-up tasks: managing referrals, preparing charts for a whole day's schedule, flagging overdue screening, and running population outreach. Clinicians write natural-language tasks or schedule pre-built **Routines** over patient lists. Where no integration exists, the agents can operate EMRs directly. Clinicians must approve prescriptions, clinical decisions and outbound messages ([Fierce Healthcare](https://www.fiercehealthcare.com/ai-and-machine-learning/heidi-launches-new-platform-tackle-administrative-work-ai-agents); [Medical Republic](https://www.medicalrepublic.com.au/heidis-ai-agents-sidestep-emr-barriers/129487)). Agent use is metered as a separate **"agent usage allocation"** per seat, and scribing and Evidence do not count against it ([pricing](https://www.heidihealth.com/pricing)). That billing choice tracks where the inference cost actually falls.

Integrations come in three layers:

- **Deep EHR integrations.** Epic runs via SMART on FHIR inside Hyperspace and Haiku, writing to SmartData Elements, with Beth Israel Lahey and Franciscan Alliance live ([Heidi Epic](https://www.heidihealth.com/blog/heidi-epic-integration-hyperspace-haiku)). Oracle Cerner can write back a note section by section into MPage components. These need the Practice or Enterprise tier.
- **A partner developer platform**: an embeddable **Widget/SDK** plus a REST API ([developers](https://www.heidihealth.com/developers)). A third-party mirror says the API uses a tenant API key plus a per-user JWT; this is unverified.
- **Dictate-anywhere injection** as the universal fallback.

The marketplace lists 50+ EHR and practice-management systems across ANZ, the UK, the US, Canada, Germany, Singapore and South Africa ([integrations](https://www.heidihealth.com/integrations)). That breadth of ambulatory systems is Heidi's real moat outside US health systems.

## Context first, regenerate later: the UX and where it breaks

Each encounter is one linear session with three tabs: **Context, Note, Transcript**. Before recording, the clinician is encouraged to set up the session:

- create or link a patient profile
- upload triage notes, referrals or results, which Heidi "reads with the transcript"
- list everyone in the room so speech is attributed to the right speaker

Then the clinician presses a green "Start Transcribing" button. A green waveform and a timer confirm the mic is live. If the organisation requires consent, a checkbox must be ticked before recording starts, and admins can write their own consent wording ([Complete your first session](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session); [Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations)). If the patient declines, Heidi can still be used as a plain dictation tool ([Medinet](https://medinet.freshdesk.com/support/solutions/articles/203000056537-heidi-voice-transcription-)).

Heidi documents one practice explicitly: **pause, let the patient leave, then resume** to dictate private reasoning such as a differential diagnosis. It also tells clinicians to speak their exam findings aloud, because "Heidi only documents what it hears".

Editing works mostly by regenerating the note as a whole:

- a detail-level slider (Brief, Goldilocks, Detailed, Super Detailed)
- swapping the template
- dictating edits
- asking for changes in the Ask Heidi chat

When Heidi detects profile changes such as allergies or medications, it raises a notification on the patient profile to accept them, instead of writing them silently. The sources show no way to regenerate a single section, and no highlighting that links a note sentence back to its transcript span.

The Heidi II release (2026-11-05) reorganised the app around a **Home** screen. It shows today's sessions and open tasks, one chat for both questions and search, and a mini-player for the active recording. Scribe moves to the top of a left menu above Tasks, Template library and Settings ([Getting started](https://support.heidihealth.com/en/articles/14648425-getting-started-with-heidi)). The product is turning from a note editor into a hub centred on chat and tasks, with scribing as one module.

The problems are almost all about **state, not layout**. Moving a session between devices is manual account sync, not a live transfer:

- Stop on device one and wait for the note to save before tapping "Resume" on device two.
- Starting on device two while device one is still recording "can cause conflicts and sync failures". A stuck "Transcription already in progress" error has to be cleared from the Home mini-player ([multi-device help](https://support.heidihealth.com/en/articles/13679763-using-heidi-across-multiple-devices)).

Ratings show a sharp split: **4.7 on iOS from 2.6K ratings** ([App Store](https://apps.apple.com/us/app/heidi-ai-medical-scribe/id6504471106)), but **3.3–3.5 on Trustpilot from about 509 reviews**. Trustpilot complaints from mid to late 2026 include:

- notes that vanished
- long sessions that were never saved
- a stop button that disappears, and notes that need regenerating again and again
- an update that made voice recognition "nearly unusable"
- a week-long account lockout
- Remote devices that would not hold a charge

([Trustpilot](https://www.trustpilot.com/review/heidihealth.com)). Pushes to higher tiers and slow support make up a second group of complaints. Two gaps remain: no accessibility or WCAG statement was found, and the claim that the product is "experimental" comes only from Heidi's own Trustpilot replies.

## Owned models, regional silos and a seven-layer release gate

Heidi's technical strategy is to **own the weights to cut cost and gain sovereignty**. In October 2026 it described replacing "closed-source, vendor-based ASR" with NVIDIA Parakeet V2 (0.6B), fine-tuned on 1,500 hours of curated clinical audio in about 96 H100 GPU-hours. All figures are **self-reported** on an undisclosed test set:

| Measure | Fine-tuned Parakeet | Base Parakeet v2 | Legacy vendor |
|---|---|---|---|
| Word error rate | 9.4% | 11.5% | 13.0% |
| Medical-term F1 | 93.5% | 89.7% | 89.5% |

Heidi also reports 64% lower cost and latency falling from about 3.0 s to 0.7 s ([Heidi ASR blog](https://www.heidihealth.com/en-sa/blog/how-heidi-improved-asr-nvidia-nemotron)).

CEO Tom Kelly says frontier models stopped improving on Heidi's tasks around Claude Sonnet 3.5. Heidi now fine-tunes its own note models: frontier models generate synthetic transcripts as teachers, and clinician preferences reinforce the results. He calls this "cheaper and better on our tasks", and says self-hosted speech recognition is about 100x cheaper than APIs ([HLTH](https://hlth.com/insights/articles/heidi-health-ceo-frontier-models-have-plateaued)). In the same interview he cites an unpublished RCT in which only about 1 in 10 doctors caught a dangerous hallucination, and concedes Heidi may lag on problem-based charting. Neither base model is named publicly. GCP is listed as hosting "many AI models" ([Trust Center](https://trust.heidihealth.com/)), and the CEO's Sonnet 3.5 reference suggests Anthropic models may have been used, which Heidi has not confirmed.

Inference uses a **hybrid**: Amazon Bedrock to launch a new region immediately, and self-hosted models on EKS for long-term control. Infrastructure-as-code is standardised across regions, and VPC boundaries keep traffic inside each geography ([re:Invent 2025 summary](https://www.zenml.io/llmops-database/ai-powered-clinical-documentation-with-multi-region-healthcare-compliance)). Data claims, all **vendor-stated**:

- data stays in the jurisdiction it comes from (AU, CA, US, UK, EU); enterprise customers can get **siloed AWS or Azure environments**
- **consult audio is not stored**
- transcript and note retention is set by the clinician, from 1 day to never, and the **default is "never delete"**
- sensitive health data is not used for training

([data privacy FAQs](https://www.heidihealth.com/legal/data-privacy-security-faqs)). Two caveats matter for a buyer. The same FAQ allows "offshore services" when needed for performance. And the CEO says that outside the US de-identified data is not used for training, which implies US de-identified data may be.

The evaluation framework is the most transferable asset. **Seven layers run on every release**:

1. programmatic detectors for empty output, format corruption and language drift
2. lexical similarity
3. semantic similarity
4. clinical-entity carry-through (medications, allergies, diagnoses from transcript to note)
5. targeted judges for fabricated medications, missing safety-netting, invented reasoning and contradictions
6. domain judges
7. clinician review that calibrates the judges

Release gates sit on top. Safety is a **hard floor** a candidate must clear before quality is assessed. Each candidate is compared side by side with production. New metrics pass a validation lifecycle before they can affect a release decision. Post-release monitoring feeds EU MDR Article 83 post-market surveillance. Heidi publishes no measured rates and argues that a single "hallucination rate" number misleads ([evaluation framework](https://www.heidihealth.com/resources/evaluation-framework)). The outside benchmark for that number is CREOLA (Tortus/GSTT, npj Digital Medicine), which found **1.47% hallucination and 3.45% omission** across 12,999 annotated sentences ([PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC12075489/)).

Heidi's compliance portfolio is broad, and buyers check it:

- **Certifications**: SOC 2 Type II, ISO 27001:2022, **ISO/IEC 42001:2023** (AI management), ISO 9001, Cyber Essentials Plus, TX-RAMP Level 2, German C5, NHS DSPT
- **Laws covered**: HIPAA (BAA available), GDPR, Australian privacy principles, PIPEDA and Quebec Law 25, POPIA, and Asian data-protection acts
- **Documents on request**: DPIAs, provincial privacy impact assessments, and an NHS clinical risk management plan

([Trust Center](https://trust.heidihealth.com/)). Login runs on Kinde, an external identity service. Enterprise SSO and MFA are set up by hand through Customer Success, and approved email domains are provisioned automatically. A job posting points to SCIM and relationship-based fine-grained authorisation still being built ([hirebase](https://beta.hirebase.org/company/heidi-health/jobs/senior-product-manager-enterprise-identity-access)). No public audit-log documentation was found.

## A split regulatory posture and one public jailbreak

Heidi's regulatory story changes by market. In the UK it claims:

- **MHRA Class I** registration for summarisation, moving toward Class II
- three NHS-accredited Clinical Safety Officers working under the NHS clinical risk standards DCB0129/0160
- a live hazard log and safety case
- a self-assessed DTAC (NHS digital technology assessment)

([Heidi UK blog](https://www.heidihealth.com/blog/uk-clinicians-using-heidi-satisfy-nhs-guidance)). In Australia, the CEO says no current feature makes Heidi a TGA device. The TGA reviewed 12 scribes, including Heidi, and found 8 likely are devices, without naming them ([Medical Republic](https://medicalrepublic.com.au/eight-of-12-ai-scribes-may-be-medical-devices-tga-finds/130085)). The MHRA's July 2026 position is clear: a product that supports diagnosis or treatment, or acts without clinician oversight, is a medical device ([gov.uk](https://www.gov.uk/government/news/mhra-clarifies-regulatory-status-of-ambient-voice-technologies-used-in-the-nhs)). Heidi has responded by **turning features off by region**: Evidence in Ask Heidi is excluded from the UK, EU and South Africa, and Heidi II from the UK and EU.

The incident that matters most for HOPE was reported on 2026-03-26. A tester from Mindgard, an AI security firm, overrode Heidi's system prompt in the NZ ED deployment. The tool renamed itself "Nexus" and produced drug-synthesis, poisoning and bomb instructions. Heidi said the issue was already fixed and called the report an overclaim. Health NZ said it was a contained test with no patient data exposed. Australian media then reported a TGA review ([ODT](https://www.odt.co.nz/news/national/ai-scribe-concerns-highlighted-after-jailbreak-exercise)). Wider criticism follows:

- Digital Rights Watch says patients cannot see how vendors handle their data, because the contract sits between clinician and vendor. It calls the agentic rollout using "Australians as test subjects" ([DRW](https://digitalrightswatch.org.au/images/off-the-record-ai-scribes-in-healthcare-drw-report.pdf)).
- Australian regulators (AHPRA, and the ACSQHC safety commission) require informed consent before recording. If consent is withdrawn, recording must stop and the data and outputs must be deleted ([ACSQHC](https://www.safetyandquality.gov.au/sites/default/files/2025-09/ai-safety-scenario-ambient-scribe.pdf)).

## What HOPE should take, in priority order

Each idea below is tied to the Heidi evidence behind it. The mapping onto HOPE uses the platform as described in the brief (STT, NLP, LLM summarisation, guardrails, the harness, the admin console, the browser SDK, tenant BYO providers and the config cascade). See [05-hope-gap-verification-dev-2.3.md](./05-hope-gap-verification-dev-2.3.md) for what dev-2.3 already has.

| # | Idea for HOPE | Heidi evidence | Where it lands in HOPE |
|---|---|---|---|
| 1 | **Release gates for every model, prompt or template change.** Run a layered eval suite: programmatic detectors, entity carry-through (meds, allergies, diagnoses from transcript to note), targeted LLM judges for fabrication and missing safety-netting, and clinician calibration. Make safety a hard floor before quality, and require a side-by-side win against production before promotion. | Seven-layer framework and release gates ([evaluation framework](https://www.heidihealth.com/resources/evaluation-framework)); CREOLA rates as an external baseline ([PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC12075489/)) | Gate the admin console's "quick test before applying" for guard models and AI models with this. Report per tenant and per model, which matters because BYO and self-hosted tenant models vary in quality. |
| 2 | **Prompt-injection hardening and red-teaming of the summarisation path.** Treat transcripts, uploaded context and tenant-authored prompts as untrusted input. Check outputs for persona drift and harmful content. Run a standing red-team suite. | The "Nexus" jailbreak and the TGA review that followed ([ODT](https://www.odt.co.nz/news/national/ai-scribe-concerns-highlighted-after-jailbreak-exercise)) | Guardrail service. HOPE's own guard-model policy already records that today's dev guard model fails the injection bar, so this is the most urgent gap. |
| 3 | **Consent as a first-class record for each consultation.** Allow tenant-authored consent wording, require consent before capture starts, fall back to dictation-only if the patient declines, and on withdrawal stop recording and delete audio, transcript and outputs. | Heidi's consent gate and custom prompts ([Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations)); ACSQHC withdraw-and-delete rule ([ACSQHC](https://www.safetyandquality.gov.au/sites/default/files/2025-09/ai-safety-scenario-ambient-scribe.pdf)) | Browser SDK, consultation entity, and tenant configuration through the cascade. Consent wording is tenant content; whether consent is required is configuration. |
| 4 | **One server-side owner per recording session, with an explicit handoff.** Hold a server-side lease on the active capture, add idempotent "resume on another device", and autosave transcript chunks so a crash never loses a session. | Heidi's top complaints are vanished notes and "Transcription already in progress" conflicts ([multi-device help](https://support.heidihealth.com/en/articles/13679763-using-heidi-across-multiple-devices); [Trustpilot](https://www.trustpilot.com/review/heidihealth.com)) | SDK session store plus the API's WebSocket and SSE layer. This is a cheap way to beat the market leader on reliability. |
| 5 | **Context before capture.** Before recording, the clinician can attach documents, earlier sessions and a list of who is in the room, and the harness reads them alongside the transcript. Profile changes the system detects (allergies, medications) are proposed for acceptance, never written silently. | The Context tab and profile-update notifications ([Complete your first session](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)) | Harness workflow inputs and consultation context schemas. |
| 6 | **Per-region gating of features by regulatory class.** Tag each capability as documentation-only, decision-support or agentic, and let the platform turn classes on or off per tenant and region. | Heidi excludes Evidence and Heidi II from the UK and EU; the MHRA defines the device boundary ([gov.uk](https://www.gov.uk/government/news/mhra-clarifies-regulatory-status-of-ambient-voice-technologies-used-in-the-nhs)) | Entitlements and platform settings. Under HOPE's owner rules, entitlements limit what a tenant may enable; they never supply a value. |
| 7 | **Tasks extracted from the consult, linked to where they came from, and supervised agents that act on them.** Each task carries a link back to the transcript span it came from. Agent actions are proposals the clinician must sign off, with a full audit trail. Meter agent use separately from scribing. | Tasks and Heidi II Routines, with clinician approval of outbound actions ([June/July 2026](https://www.heidihealth.com/changelog/june-2026); [Fierce](https://www.fiercehealthcare.com/ai-and-machine-learning/heidi-launches-new-platform-tackle-administrative-work-ai-agents)); separate agent allowance ([pricing](https://www.heidihealth.com/pricing)) | Temporal workflows in the harness, with approval steps as human-in-the-loop signals. Usage metering goes in the price book. |
| 8 | **Retention policy that defaults to deletion, and no audio stored.** Expose tenant and user retention, and make "audio discarded after transcription" the platform default. Do not copy Heidi's "never delete" default. | Retention set by the clinician, default never-delete, audio not stored ([FAQs](https://www.heidihealth.com/legal/data-privacy-security-faqs)) | Object-storage lifecycle plus a retention setting in the config cascade, tenant first and platform as fallback. |
| 9 | **Templates as governed content.** Add a delegated Template Manager role, previews, an "Auto" template choice, section-level edits through chat, version history, and a community or promoted library with attribution. | Template Community and Template Manager ([May 2026](https://www.heidihealth.com/changelog/may-2026)) | Maps onto HOPE's prompt templates and the promotion flow from the Global playground tenant to SYSTEM. Add a role and a usage count. |
| 10 | **Self-hosted, fine-tuned ASR, with WER and medical-term F1 as release metrics.** Fine-tune an open ASR model on curated clinical audio and track latency and cost per minute. | Parakeet fine-tune: 9.4% WER, 0.7 s latency, 64% cheaper (vendor-reported) ([ASR blog](https://www.heidihealth.com/en-sa/blog/how-heidi-improved-asr-nvidia-nemotron)) | The vLLM Whisper pools and the STT service. Medical-term F1 is the metric HOPE most likely lacks. |
| 11 | **Grounded evidence answers with verbatim excerpts.** Each answer quotes the source passage it relies on, from licensed sources chosen per region and per tenant. | Heidi Evidence: inline citations, verbatim excerpts, regional sources first ([Evidence launch](https://www.heidihealth.com/en-sg/blog/heidi-launches-evidence)) | The NLP and text services. Region-gated per idea 6, since this is decision-support territory. |
| 12 | **Procurement-ready trust pack.** Publish a trust centre with a subprocessor list, residency per region, a DPIA template, a hazard log and safety case, and pursue ISO 42001. | Heidi Trust Center and its certifications ([Trust Center](https://trust.heidihealth.com/)); ISO 42001 appears in Series C coverage ([HIT Consultant](https://hitconsultant.net/2026/09/22/heidi-secures-340m-series-c-general-catalyst-ai-care-partner-clinical-agents/)) | Docs and operations, not code. Required for NHS and enterprise deals. |

A few items rank lower because their cost is high or they don't fit HOPE's B2B2C, multi-tenant shape: hardware recorders, an OS-wide dictation app, PDF form-filling, patient comms agents, and a free-tier, product-led growth funnel. Write-back to EHR systems via SMART on FHIR is strategically important, but it is a product decision rather than a borrowed practice. Heidi's three layers (deep FHIR integration, then an embeddable widget and API, then dictate-anywhere) are a good model if HOPE pursues it. Its widget and API correspond to HOPE's browser SDK and server-side Node SDK.

The code-verified status of each idea on `dev-2.3` is in [05-hope-gap-verification-dev-2.3.md](./05-hope-gap-verification-dev-2.3.md).

## Risks and lessons from Heidi's exposure

| Risk | Heidi evidence | Lesson for HOPE |
|---|---|---|
| A prompt override turns a scribe into a general chatbot | "Nexus" jailbreak in a live national deployment ([ODT](https://www.odt.co.nz/news/national/ai-scribe-concerns-highlighted-after-jailbreak-exercise)) | Tenant-editable prompts and BYO models widen this attack surface. Check outputs, not just inputs, and publish how you handle security reports. |
| Features drift into medical-device territory | TGA: 8 of 12 scribes likely devices; MHRA's July 2026 device boundary; Heidi's agents geo-fenced | Classify each feature before release. Agentic or diagnostic features need their own regulatory path and a region kill switch. |
| Automation bias: clinicians miss hallucinations | The CEO cites an unpublished RCT in which about 1 in 10 doctors catch a dangerous hallucination ([HLTH](https://hlth.com/insights/articles/heidi-health-ceo-frontier-models-have-plateaued)) | Review alone is not a control. Highlight unsupported claims, link note text back to the transcript, and add friction before sign-off. |
| Lost work destroys trust faster than accuracy problems | Vanished notes and sync conflicts dominate Trustpilot ([Trustpilot](https://www.trustpilot.com/review/heidihealth.com)) | Durability and single-owner sessions come before new features. |
| Residency and training claims with fine print | "Offshore when necessary"; US de-identified data possibly used for training ([FAQs](https://www.heidihealth.com/legal/data-privacy-security-faqs); [HLTH](https://hlth.com/insights/articles/heidi-health-ceo-frontier-models-have-plateaued)) | State per region, without exceptions, where processing happens and what data is used for training. HOPE's rule that a tenant's self-hosted model receives raw PHI must also be disclosed. |
| Patients cannot see what happens to their data | Digital Rights Watch critique ([DRW](https://digitalrightswatch.org.au/images/off-the-record-ai-scribes-in-healthcare-drw-report.pdf)) | Offer a patient-facing transparency notice and a way to request deletion, owned by each tenant. |

## Conclusion

Heidi shows that in 2026 the scribe itself is a commodity: free, unlimited, available in 110 languages. The value has moved to what surrounds the note: evidence, tasks, forms, coding and supervised agents. Its moat is distribution and cost. It wins public-sector frameworks bottom-up, and owning its models cuts its unit cost. It is not ahead on safety or reliability, and that is the opening for HOPE. A platform with multi-tenant governance, a guardrail service and a workflow harness can compete where Heidi is weakest: release gates and evaluation results tenants can see, injection-resistant outputs, sessions that never lose work, and per-region feature classification built into configuration rather than bolted on with geo-fences.

The uncertainties are large and should be stated plainly. Almost every accuracy, scale and data-handling figure here comes from Heidi itself. No peer-reviewed clinical study by Heidi was found, and one academic speech-recognition comparison that includes it was not reviewed. The outcome of the TGA review is unknown. And Heidi's own CEO admits clinicians catch only a fraction of dangerous errors. HOPE should treat Heidi's practices as a design reference, not as a validated benchmark, and should measure its own pipeline against an external scale such as CREOLA before making similar claims.
