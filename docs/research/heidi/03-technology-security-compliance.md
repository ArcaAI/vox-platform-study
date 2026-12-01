# Heidi Health — Technology, Architecture, Security & Compliance (as of 2026-12-01)

> Status: research (2026-12-01). Point-in-time competitor research from public sources; most Heidi figures are vendor-reported. Not authoritative for HOPE code. Index: [README.md](./README.md).

Note on sources: most of this is Heidi's own pages (marketing, support, trust centre), plus an AWS re:Invent 2025 talk write-up, an HLTH CEO interview, TGA/press items. Self-attested claims are flagged. The trust centre (trust.heidihealth.com) was fetched but several lists on it were truncated, and most documents are behind a request form.

## AI stack (ASR/STT, LLMs, own models, vocabulary, accuracy, evaluation)

### Takeaway
Heidi is moving from vendor APIs to models it owns. Speech recognition is now a fine-tuned NVIDIA Parakeet model. The CEO says note generation uses Heidi's own fine-tuned models, distilled from frontier models with clinician-preference reinforcement. No LLM vendor is named in public. GCP is the subprocessor for "many AI models", and AWS Bedrock is used to launch new regions quickly. Evaluation is a seven-layer framework (programmatic checks, lexical, semantic, entity extraction, targeted and domain judges, human review) with release gates. No measured hallucination rate is published.

### Cited Findings
- ASR: Heidi replaced "closed-source, vendor-based ASR" with its own stack built on NVIDIA NeMo. The base model is the open Parakeet V2 0.6B TDT, fine-tuned on 1,500 hours of curated clinical audio (8x H100, about 12 h, 96 GPU-hours). Post dated 2026-10-20. — [Heidi blog: ASR with NVIDIA Nemotron](https://www.heidihealth.com/en-sa/blog/how-heidi-improved-asr-nvidia-nemotron)
- Self-reported WER on a non-curated set: fine-tuned 9.4%, base Parakeet v2 11.5%, legacy vendor 13.0%. Medical-term F1: 93.5% vs 89.7% vs 89.5%. 54.5% win rate in blind side-by-side tests. 64% lower operating cost for English transcription. End-to-end latency down from about 3.0 s to about 0.7 s. Owning the weights lets Heidi deploy in any region or private cloud. — [same](https://www.heidihealth.com/en-sa/blog/how-heidi-improved-asr-nvidia-nemotron)
- Exploratory work: NVIDIA Nemotron 3 Speech-to-Speech and Nemotron-VoiceChat for front-desk voice agents. — [same](https://www.heidihealth.com/en-sa/blog/how-heidi-improved-asr-nvidia-nemotron)
- Product claim: the "clinical voice model" has medication names, anatomy and specialty terms built in. Transcription in 110+ languages. — [Heidi medical speech-to-text](https://www.heidihealth.com/solutions/medical-speech-to-text-software)
- CEO Tom Kelly (interview recorded 2026-08-12, published 2026-11-10):
  - Frontier models stopped improving on Heidi's tasks around Claude Sonnet 3.5. "The models get different, not better."
  - Heidi now fine-tunes its own models. Frontier models act as supervisors to generate synthetic transcripts, then clinician-preference signals reinforce the results. He says this is "cheaper and better on our tasks."
  - Self-hosted STT is about 100x cheaper than APIs.
  - Heidi would switch back to a third-party model if a better, cheaper and consistent one appeared.
  - — [HLTH: Heidi CEO says frontier models have plateaued](https://hlth.com/insights/articles/heidi-health-ceo-frontier-models-have-plateaued)
- The same interview cites an unpublished RCT in which about 1 in 10 doctors catch a dangerous hallucination in AI notes. Kelly concedes Heidi may be "maybe not quite as good" on structured, problem-based charting benchmarks. — [HLTH](https://hlth.com/insights/articles/heidi-health-ceo-frontier-models-have-plateaued)
- Inference architecture (AWS re:Invent 2025 talk): a hybrid of Amazon Bedrock (immediate model availability in a new region, solving cold start) and self-hosted models on Amazon EKS (long-term control). — [ZenML LLMOps database summary of re:Invent 2025 talk](https://www.zenml.io/llmops-database/ai-powered-clinical-documentation-with-multi-region-healthcare-compliance)
- The trust-centre subprocessor list names Google Cloud Platform for "Hosting and processing for many AI models". — [Heidi Trust Center](https://trust.heidihealth.com/)
- Evaluation framework: seven layers run in parallel on every release:
  1. programmatic detectors (empty output, format corruption, language drift)
  2. lexical similarity
  3. semantic similarity
  4. structured clinical-entity extraction (meds, allergies, diagnoses carried from transcript to note)
  5. targeted judges (fabricated meds, missing safety-netting, invented reasoning, contradictions)
  6. domain judges
  7. human clinician review that calibrates the judges
  
  — [Heidi evaluation framework](https://www.heidihealth.com/resources/evaluation-framework)
- Release gates in the framework:
  - The full test set runs, and flagged outputs go to a clinician.
  - Each candidate is compared side by side with production.
  - Safety is a "hard floor" that must clear before quality is assessed.
  - Post-release monitoring feeds post-market surveillance under EU MDR Art. 83.
  - New metrics go through a lifecycle (conceptualise, define, validate, stratify, deploy, externally validate) before they influence a release decision.
  - Heidi's answer-engine product, "Heidi Evidence", is scored on 15 dimensions (faithfulness, harm risk, citation, and others).
  - The page publishes no measured rates and argues that a single "2% hallucination rate" figure is misleading.
  
  — [same](https://www.heidihealth.com/resources/evaluation-framework)
- Evaluation as described at re:Invent: clinicians in the loop, LLM-as-judge pre-screening with human review of flagged cases and spot checks, synthetic consultations generated by LLMs (audio and text) plus mock consults, JupyterHub on EC2 for clinician review, and metrics of WER, template adherence and hallucination rate. — [ZenML](https://www.zenml.io/llmops-database/ai-powered-clinical-documentation-with-multi-region-healthcare-compliance)
- A 2026 LLM Ops Engineer posting covers tracking "hallucination rates, and error classes" in production. — referenced in search results for [Heidi careers](https://www.heidihealth.com/careers/028b77a2-0074-4333-9b3f-2dd408589582) (not fetched in full)
- Heidi has been an external subject in academic ASR comparisons, e.g. a KCL study of orthodontic records. Details were not reviewed. — [KCL manuscript](https://kclpure.kcl.ac.uk/ws/files/352269625/Final_manuscript.pdf)

### Inferences
- The mention of Claude Sonnet 3.5, together with GCP "many AI models" and Bedrock, suggests Anthropic models (via Bedrock and/or Vertex) were used historically, and maybe still are as teachers or fallbacks. This is not confirmed.
- The strategy is a cost and sovereignty play: own ASR and LLM weights → deploy on EKS in any region → cut API margin. That mirrors a self-hosted engine approach like ours (vLLM Whisper, local LLM tiers).
- Heidi's evaluation framework is close to a guardrail/LLM-judge pipeline. Its cited "EU MDR Art. 83 post-market surveillance" suggests it is preparing a higher device class in the EU.

### Gaps
- No public naming of the current LLM base models or the vendors behind note generation.
- No published peer-reviewed clinical study by Heidi was found. The RCT cited by the CEO is unpublished.
- WER figures are self-reported on an undisclosed test set.

## Infrastructure, data residency, retention, de-identification, training use

### Takeaway
Heidi runs primarily on AWS, with Azure and GCP as additional subprocessors. Data is kept in the jurisdiction it comes from (AU, CA, US, UK, EU, and others), with VPC boundaries per region. Heidi says it does not store consult audio. Note and transcript retention is clinician-configurable and defaults to "never delete". Heidi says sensitive health data is not used for training, and outside the US de-identified data is not used either.

### Cited Findings
- Subprocessors:
  - AWS: hosting and storage in US, Canada, EU, UK, Australia, Switzerland
  - Microsoft Azure: hosting and storage in US, Japan, Australia, Sweden, UAE
  - Google Cloud Platform: AI-model hosting and processing, locations not stated
  - Stripe: payments, no PHI
  
  The trust-centre FAQ says data is stored in its originating jurisdiction for AU, CA, US, UK and EU. — [Heidi Trust Center](https://trust.heidihealth.com/)
- Canada: data is stored and processed in Canada (AWS, Quebec). US data is on US servers. — [Heidi support: Canadian commitment](https://support.heidihealth.com/en/articles/12310195-canadian-commitment-to-privacy-security)
- re:Invent talk: Australian data must stay in ap-southeast-2 or ap-southeast-4, and US data in us-east-1 or us-west-2. Infrastructure-as-code is standardised across regions. VPCs keep traffic inside geographic boundaries. "Data locality" covers how data moves through the system, not only where it is stored. Scale claimed: more than 370k clinicians and 10M consults per month (2025). — [ZenML](https://www.zenml.io/llmops-database/ai-powered-clinical-documentation-with-multi-region-healthcare-compliance)
- Enterprise customers can get "siloed AWS and Azure environments". Processing uses "localised and, when necessary for performance, offshore services". Compliance relies on pseudonymisation, non-retention and compliant local storage. Kinde (auth) and Stripe are named as processors. — [Heidi data privacy & security FAQs](https://www.heidihealth.com/legal/data-privacy-security-faqs)
- Audio and retention: "Heidi does not store audio recordings of patient consultations". Retention of transcripts and notes is configurable from 1 day to never, and the default is "never delete". Deleted data is unrecoverable. In offline mode, data is encrypted at the hardware level on the device. — [Heidi FAQs](https://www.heidihealth.com/legal/data-privacy-security-faqs)
- Clinicians can choose automatic deletion and can export their data at any time. — [Heidi Canada support](https://support.heidihealth.com/en/articles/12310195-canadian-commitment-to-privacy-security)
- Training: "We don't use any of your sensitive health information for model training". Data is never sold. — [Heidi FAQs](https://www.heidihealth.com/legal/data-privacy-security-faqs)
- The CEO says patient-identifiable data is not used for training, and outside the US de-identified data is not used either. This implies de-identified US data may be used. — [HLTH](https://hlth.com/insights/articles/heidi-health-ceo-frontier-models-have-plateaued)
- Encryption: TLS 1.2+ in transit and AES-256 at rest. Annual CREST-accredited penetration testing. — [Heidi UK NHS guidance blog, 2026-09-04](https://www.heidihealth.com/blog/uk-clinicians-using-heidi-satisfy-nhs-guidance)

### Inferences
- Offering a siloed AWS/Azure tenancy for enterprise is a dedicated-deployment tier, comparable to our multi-tenant vs dedicated question.
- "Offshore when necessary for performance" conflicts somewhat with the strict-residency messaging. Residency guarantees may hold for storage while processing can sometimes cross borders. Check the DPAs.
- The training-data stance probably differs by region: US de-identified data appears to be in scope.

### Gaps
- The pseudonymisation method (what gets pseudonymised before LLM calls, and by what technique) is not documented publicly.
- Which GCP regions process AI workloads is not stated.
- Exact Azure use (whether it is Azure OpenAI) is unknown.

## Security & compliance (certifications, laws, trust centre, SSO/RBAC/audit)

### Takeaway
Heidi has a broad portfolio: SOC 2 Type II, ISO 27001:2022, ISO 42001:2023 (AI management), ISO 9001, Cyber Essentials Plus, TX-RAMP Level 2, German C5 and NHS DSPT. It addresses HIPAA (BAA available), GDPR, APP, PIPEDA plus provincial laws, POPIA, and Asian PDPAs. Enterprise features include SSO/MFA, domain provisioning and admin roles. SCIM and fine-grained authorization appear to be on the roadmap. Public audit-log documentation was not found.

### Cited Findings
- Trust centre lists:
  - SOC 2 Type II, ISO 27001:2022, ISO/IEC 42001:2023, ISO 9001, UK Cyber Essentials Plus, TX-RAMP Level 2, C5 (Germany), NHS DSPT
  - Laws: HIPAA, GDPR, APP, PIPEDA, Quebec Law 25, PHIPA (ON), Alberta HIA/PIPA, BC PIPA, plus other provinces, POPIA, Malaysia/Singapore PDPA, HK PDPO
  - Documents on request: BAA, EU/Spain/German/SA DPAs, DPIA (EU Scribe), NHS Clinical Risk Management Plan, UK Incident Response Plan, System Security Plan, Ontario/BC/Alberta PIAs, TGV Santé Québec certification
  
  — [Heidi Trust Center](https://trust.heidihealth.com/)
- Earlier UK blog (2026-09-04): Cyber Essentials held, Cyber Essentials Plus audit in progress. The trust centre now lists Plus. — [Heidi UK blog](https://www.heidihealth.com/blog/uk-clinicians-using-heidi-satisfy-nhs-guidance)
- SOC 2 Type 2 announcement. — [Heidi blog SOC 2](https://www.heidihealth.com/blog/soc-2-type-2-certification)
- ISO 27001 announcement. — [Heidi blog ISO 27001](https://www.heidihealth.com/blog/iso-27001-certification)
- HIPAA is a self-attested "meets HIPAA" claim, and a BAA is available via the trust centre. — [Heidi FAQs](https://www.heidihealth.com/legal/data-privacy-security-faqs); [Trust Center](https://trust.heidihealth.com/)
- Enterprise: SSO/MFA is set up through Customer Success with the customer's IT team. With SSO, approved email domains are auto-provisioned. Global admin covers users, roles and seats. Team admins manage members and team policies. — [Heidi support: org settings & provisioning](https://support.heidihealth.com/en/articles/14648705-admins-organisation-settings-and-provisioning); [Getting started with enterprise](https://support.heidihealth.com/en/articles/14648430-getting-started-with-heidi-for-enterprise)
- A Senior PM, Enterprise Identity & Access posting describes SSO, ReBAC, SCIM and fine-grained authorization work. — [hirebase listing](https://beta.hirebase.org/company/heidi-health/jobs/senior-product-manager-enterprise-identity-access)
- Customer authentication via Kinde. — [Heidi FAQs](https://www.heidihealth.com/legal/data-privacy-security-faqs)

### Inferences
- ISO 42001 plus a published evaluation framework is a governance differentiator worth matching. It is a certifiable AI management system that buyers increasingly ask for.
- Auth runs on a third-party IdP-as-a-service (Kinde), and authorization is moving toward ReBAC/FGA, which suggests a Zanzibar-style model such as OpenFGA. This is inferred from the job posting.

### Gaps
- No public docs on audit logs, SAML specifics or SCIM availability.
- The SOC 2 report scope and period, and the certifying bodies, are not public; documents are released on request.

## Regulatory / medical device positioning & clinical safety governance

### Takeaway
UK: Heidi claims MHRA Class I registration for summarisation, a move toward Class II/IIa, three NHS-accredited Clinical Safety Officers, DCB0129/0160 hazard log and safety case, internal DTAC, and DSPT. Australia: the CEO says no current features make Heidi a TGA medical device, while the TGA says 8 of the 12 scribes it reviewed likely are devices, without naming them. EU: no CE/MDR certificate was found. Heidi's evaluation page nonetheless references EU MDR post-market surveillance. Heidi frames itself as an administrative support tool, not a decision-maker.

### Cited Findings
- UK (2026-09-04):
  - Internal DTAC self-assessment across five domains
  - DSPT "fully compliant"
  - Three NHS-accredited CSOs under DCB0129/0160: Dr Hannah Allen (UK CMO), Dr Samuel Adedero, Dr Kieran McLeod
  - Hazard log and Clinical Safety Case Report kept current
  - MHRA Class I registration for summarisation, progressing toward Class II
  - DPIA for NHS deployments
  - Controls: filters, prompt review, flags for clinical-support use, review of user inputs and templates
  
  — [Heidi UK NHS guidance blog](https://www.heidihealth.com/blog/uk-clinicians-using-heidi-satisfy-nhs-guidance)
- An industry tracker lists Heidi as a self-declared Class I (UKCA/MHRA) device with Class IIa in progress. Competitors cited there: Tandem (EU MDR IIa) and TORTUS (UKCA IIa). The source is competitor-adjacent, so treat with caution. — [iatrox regulatory tracker](https://www.iatrox.com/blog/ai-scribe-regulatory-status-tracker-2026); [iatrox Heidi IIa](https://www.iatrox.com/blog/heidi-class-iia-certification-nhs-buyers)
- Australia: the TGA review of 12 digital scribes, which included Heidi, found 8 likely meet the device definition but did not name them. Heidi's CEO said Heidi has no features that would make it a device. As of July 2026 the review was ongoing. — [Medical Republic](https://medicalrepublic.com.au/eight-of-12-ai-scribes-may-be-medical-devices-tga-finds/130085); [TGA digital scribes](https://www.tga.gov.au/news/news-articles/new-information-digital-scribes); [Healthcare IT News](https://www.healthcareitnews.com/news/anz/8-popular-ai-scribes-may-need-medical-device-regulation-tga)
- EU MDR Art. 83 post-market surveillance plan is referenced in Heidi's evaluation framework. — [Heidi evaluation framework](https://www.heidihealth.com/resources/evaluation-framework)
- EU AI Act: Class IIa medical-device software is automatically a high-risk AI system. — [GVW blog](https://www.gvw.com/en/news/blog/detail/ai-as-a-medical-device-navigating-compliance-in-the-uk-and-the-eu)
- Heidi has also answered a 2025 questionnaire from the American Psychiatric Association (APA), its Mental Health IT inquiry, covering safety guardrails and human oversight. — [APA Heidi inquiry PDF](https://www.psychiatry.org/getmedia/384046ae-476f-4abe-902d-aa2173c24b3e/APA-MentalHealthIT-Heidi-Inquiry.pdf) (not read in full)

### Inferences
- Heidi's regulatory posture is inconsistent across markets: "not a device" in Australia, Class I in the UK, and MDR surveillance language for the EU. That reflects feature-gating by region (e.g. clinical-support features flagged). There is a market-by-market opportunity for a competitor holding Class IIa.
- No explicit EU AI Act positioning statement was found. Its ISO 42001 certification is likely its AI Act readiness signal.

### Gaps
- MHRA registration was not verified on the MHRA PARD register.
- No ISO 13485 evidence was found.
- No public EU AI Act statement was found.
- The detailed human-in-the-loop guidance given to users was not found beyond the "support, not decide" framing.

## Integration technology (EHR, API, partner embedding)

### Takeaway
Epic integration uses SMART on FHIR inside Hyperspace (desktop) and Haiku (mobile), writes back to SmartData Elements, and is listed in Epic Connection Hub. Oracle Cerner and many ambulatory EHRs are supported. A partner developer platform offers a Heidi Widget/SDK for web EHRs and a REST API (tenant API key plus per-user JWT, per a third-party mirror). Integration engineers build in Python/FastAPI with HL7/FHIR.

### Cited Findings
- Epic integration (2026-10-20):
  - SMART on FHIR, running in Hyperspace with patient and encounter context loaded automatically
  - Writes to SmartData Elements and works with SmartTools
  - Haiku mobile with offline audio upload
  - Listed in Connection Hub
  - Deployments at Beth Israel Lahey Health and Franciscan Alliance
  - UK/US rollouts, expanding to AU, then CA and Asia
  
  — [Heidi Epic Hyperspace/Haiku blog](https://www.heidihealth.com/blog/heidi-epic-integration-hyperspace-haiku); [Heidi Epic integration](https://www.heidihealth.com/epic-integration)
- Note content maps to Epic SmartSections (HPI, PE, A&P, Results, Attestation) and syncs scheduling and demographics. Third-party analysis. — [Sacra](https://sacra.com/chat/h/55094387-1dc6-4acc-a376-6e1187e18f12/)
- Oracle Cerner integration page. Integrations list includes Veradigm, WRS Health, Halaxy, Medicus and others. — [Heidi Oracle Cerner](https://www.heidihealth.com/oracle-cerner-integration); [Heidi integrations](https://www.heidihealth.com/integrations)
- Developer platform: two options for partners, the Heidi Widget/SDK (web EHRs) and the Heidi API. Use cases include mobile/tablet apps and telehealth (SDK plus API). — [Heidi developers](https://www.heidihealth.com/developers); [Developer FAQ](https://www.heidihealth.com/developers/faq)
- API detail from a third-party OpenAPI mirror (unverified against Heidi's docs): auth is a tenant API key plus per-user JWT, with server `registrar.api.heidihealth.com`. Services cover transcription, consult notes, documents, coding, Ask Heidi and patient profiles. — [apis.io Heidi](https://apis.io/providers/heidi-health/)
- Vim partnership announced October 2025 (embedding into EHR workflow). — [Heidi blog: Vim](https://www.heidihealth.com/blog/vim-and-heidi-health); [BusinessWire](https://www.businesswire.com/news/home/20251016587595/en/)
- A job posting covers backend EHR integrations "ensuring compliance with industry standards (e.g., HL7, FHIR)". — [joinrise listing](https://app.joinrise.co/jobs/heidi-health-software-engineer-integrations-5xu5)
- The product also offers dictation anywhere on screen and telehealth audio capture. This implies a desktop app or browser extension that injects text into any EHR. — [Heidi speech-to-text](https://www.heidihealth.com/solutions/medical-speech-to-text-software)

### Inferences
- The integration strategy has three tiers: (1) deep SMART on FHIR for Epic/Cerner, (2) embeddable SDK plus API for partner EHRs and telehealth, (3) dictate-anywhere desktop/browser injection as the universal fallback.

### Gaps
- The public API reference was not fetched directly. Rate limits, webhooks and BAA terms for partners are unknown.
- The HL7 v2 usage specifics are unknown.

## Engineering signals (stack, team, talks)

### Takeaway
The stack is TypeScript/React on the frontend and Python (FastAPI) on the backend, sometimes with TypeScript services. Infrastructure is AWS-centric (EKS, Bedrock, IaC), with an ML team doing NeMo fine-tuning on H100s. Roles include LLM Ops (hallucination tracking), AI engineers, enterprise identity (SCIM/ReBAC/FGA), and commerce (Stripe). The CTO and co-founder is Yu Liu. No CTO architecture interview was found.

### Cited Findings
- Job postings describe React and TypeScript frontends and Python backends. Some say "backend (Python or TypeScript) services". A London EMR/EHR integrations role prefers FastAPI. Stripe is used in commerce roles. — [builtin: Fullstack](https://builtin.com/job/software-engineer-fullstack/8408590); [wearedevelopers EMR role](https://www.wearedevelopers.com/en/jobs/ext/5695509/senior-software-engineer-backend-emr-ehr-integrations-uk); [Blackbird: Commerce Platform](https://jobs.blackbird.vc/companies/heidi-health/jobs/75559375-senior-software-engineer-commerce-platform); [builtin: Senior SWE AI](https://builtin.com/job/software-engineer-ai/8619401)
- AWS re:Invent 2025 talk "How Heidi Health is leveraging GenAI to transform the global healthcare industry". — [DEV Community summary](https://dev.to/kazuya_dev/aws-reinvent-2025-how-heidi-health-is-leveraging-genai-to-transform-the-global-healthcare-industry-6ed)
- Yu Liu is CTO and co-founder. Computer Weekly interview (not technical). — [Computer Weekly](https://www.computerweekly.com/news/366640992/Aussie-AI-health-tech-Heidi-aims-to-cure-clinical-burnout)
- NVIDIA collaboration blog (2026-10-20): NeMo and H100 training. — [Heidi ASR blog](https://www.heidihealth.com/en-sa/blog/how-heidi-improved-asr-nvidia-nemotron)
- $65M Series B (careers page announcement). — [Heidi careers](https://www.heidihealth.com/en-us/careers/00f8cc7d-ceaf-4897-819f-e308061561ae)

### Inferences
- The Python/FastAPI backend, EKS and self-hosted model architecture is technically very close to ours (FastAPI services, k8s, self-hosted Whisper via vLLM). The main differences are Heidi's scale and its owned fine-tuned models.

### Gaps
- No public GitHub organisation or open-source repos were found; not searched exhaustively.
- No dedicated engineering blog was found beyond product and partner posts.
