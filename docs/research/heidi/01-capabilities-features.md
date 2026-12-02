# Heidi Health: Capabilities, Functionalities and Features (as of 2026-12)

> Status: research (2026-12-01). Point-in-time competitor research from public sources; most Heidi figures are vendor-reported. Not authoritative for HOPE code. Index: [README.md](./README.md).

Sources are mostly Heidi's own changelog, blog and pricing pages (company claims), plus trade press (HLTH, IT Brief, Fierce Healthcare, HIT Consultant, Business Wire) and review aggregators for pricing. Research date: 2026-12-01.

## Core scribing (ambient capture, dictation, telehealth, languages, offline/mobile)

### Takeaway
Heidi offers ambient transcription with unlimited use even on Free. Capture runs on web, desktop, iOS and Android apps, a floating browser window, and a dedicated clip-on hardware recorder (Heidi Remote, March 2026). Dictate (July 2026) is a system-wide dictation tool. Heidi claims 110+ consult languages, plus 16 app UI languages.

### Cited Findings
- Free tier includes "Unlimited transcription" and "Standard templates" — [Heidi pricing](https://www.heidihealth.com/pricing)
- **Heidi Remote** (launched 2026-03-23) is Heidi's first hardware product. It is a 21g magnetic clip-on recorder with a 360° omnidirectional mic and noise reduction, a 14-hour battery, 32GB storage (100+ hours) and end-to-end encryption. It records offline and syncs when connectivity returns. It paired first with iOS; Android and desktop were "coming soon". It is sold in AU, US, CA, UK and NZ. — [Heidi changelog March 2026](https://www.heidihealth.com/changelog/heidi-updates-march-2026); [Business Wire 2026-03-23](https://www.businesswire.com/news/home/20260323553608/en/)
- By 2026-07-01, Windows Bluetooth support for Remote had returned, transcript sync was improved, and iOS/Android showed a "Heidi Remote" badge on Remote-recorded sessions. — [Heidi changelog 2026-07-01](https://www.heidihealth.com/changelog/june-2026)
- The desktop app can capture audio from specific apps (Zoom, Teams, Chrome) regardless of output device, which supports telehealth capture. — [Heidi changelog March 2026](https://www.heidihealth.com/changelog/heidi-updates-march-2026)
- Android has improved offline dictation: sessions upload and notes generate automatically when connectivity returns (March 2026). — [same](https://www.heidihealth.com/changelog/heidi-updates-march-2026)
- **Floating Window / Mini Mode** (May 2026 update, published 2026-06-03) works on the web in Chrome and Edge only. It follows the clinician across browser tabs while they work in the EHR, and lets them pause, resume or stop and add context. — [Heidi changelog May 2026](https://www.heidihealth.com/changelog/may-2026)
- **Dictate** (2026-07-01): hold a hotkey to dictate into any app at the cursor. It claims 90+ languages, no voice training, custom shortcuts, tone that adapts to the app, and hands-free formatting commands. It needs Desktop v2.4.0+ on Windows or Mac and is "free to start". — [Heidi changelog 2026-07-01](https://www.heidihealth.com/changelog/june-2026)
- Older changelog entries include "Cursor-guided dictation and better voice control" and "Mobile app, multilingual and snippets" (undated on the index). — [Heidi changelog index](https://heidihealth.com/changelog)
- **Multilingual (Beta)** added 70+ languages for a claimed total of over 110. It auto-detects language switches mid-conversation and can produce patient education in the patient's language while writing documentation in the clinician's language. The blog post is dated 26 June 2026 per the fetch, but this may be an older (2025) post; date uncertain. — [Heidi blog "Beyond scribe"](https://www.heidihealth.com/blog/beyond-scribe)
- Heidi II press coverage cites "110 languages supported" and about 2.8M patient interactions per week. — [HLTH 2026-10-06](https://hlth.com/insights/news/heidi-launches-autonomous-clinical-agents-to-automate-10m-weekly-tasks)
- The iOS and Android apps are available in 16 UI languages (FR, DE, ES, IT, PT, JA, KO, ZH Simplified and Traditional, CA, SV, among others) as of the May 2026 update. — [Heidi changelog May 2026](https://www.heidihealth.com/changelog/may-2026)
- Heidi claims it supports consults in 190 countries. — [Heidi Evidence launch blog](https://www.heidihealth.com/en-sg/blog/heidi-launches-evidence)
- Team Admins on the Practice tier can write custom patient consent prompts, shown when transcription starts (Feb 2026). — [Heidi changelog Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations)

### Inferences
- Heidi now covers every capture surface: browser, desktop app audio, mobile, a wearable and OS-wide dictation. Its offline story relies on Remote and the mobile apps.
- The 110+ language figure covers transcription and consults. App UI is 16 languages, Dictate is 90+, and Heidi II launched in only English and French. These are different numbers for different features.

### Gaps
- No primary source confirmed how many speakers diarisation supports, or whether uploading an audio file is supported in 2026.
- The original release date of the 110-language multilingual beta is unclear (the fetched date may be wrong).

## Note generation (templates, specialties, styles, personalisation)

### Takeaway
Heidi has standard and advanced templates, a Template Community, team template sharing, a Template Manager role, an "Auto" template picker, PDF Forms, and "Memory" plus persistent style learning from edits. The custom template syntax itself was not documented in the sources reached.

### Cited Findings
- Free has "Standard templates". "Advanced templates" are limited on Free. "Team template sharing" and "Template configuration 1:1" are paid features. — [Heidi pricing](https://www.heidihealth.com/pricing)
- Changelog entries include "Template Community", "Memory", "Better team management and new default templates", "Create Documents from Tasks, 100's of New Templates and New Billing Codes", "Chronic Care Plans for Australian GPs", and "Find templates at a glance" (2026-10-08). All are undated on the index except the last. — [Heidi changelog index](https://heidihealth.com/changelog)
- The desktop app has an **"Auto" template** option, where Heidi chooses the best template per session (March 2026). — [Heidi changelog March 2026](https://www.heidihealth.com/changelog/heidi-updates-march-2026)
- **Template Manager role**: team admins can delegate create and manage rights for shared templates. Template previews render markdown, and Ask Heidi can edit individual template sections (May 2026). — [Heidi changelog May 2026](https://www.heidihealth.com/changelog/may-2026)
- **PDF Forms** (2026-07-01, web, best in Chrome or Edge): upload any PDF and Heidi auto-detects and labels its fields (checkbox, radio, number, text, and date as of March). It fills them from the consult, saves them to a shared Forms library, and adds a "My Forms" page. Form templates also appear on iOS. — [Heidi changelog 2026-07-01](https://www.heidihealth.com/changelog/june-2026); Heidi claims insurance-claim and intake forms are filled from the conversation — [Heidi blog](https://www.heidihealth.com/blog/beyond-scribe)
- Specialty selection: a "Fertility specialist" option was added in Feb 2026 in all supported languages. — [Heidi changelog Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations)
- Personalisation: Heidi II's persistent memory learns each clinician's preferences, documentation style and formatting from past edits. — [HLTH 2026-10-06](https://hlth.com/insights/news/heidi-launches-autonomous-clinical-agents-to-automate-10m-weekly-tasks)
- Custom PDF headers and footers (logo, clinic details) and signatures are on Pro and Practice tiers (Feb 2026). Team-level export headers and footers came to desktop in March 2026. — [Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations); [March 2026](https://www.heidihealth.com/changelog/heidi-updates-march-2026)
- Version history for notes was named in the 2026-04-30 changelog title, and the note editor has rich text and markdown on mobile. — [Heidi changelog index](https://heidihealth.com/changelog); [2026-07-01](https://www.heidihealth.com/changelog/june-2026)

### Inferences
- Templates are a mature area with community, team and role-governed sharing. Form-filling from PDFs extends templates into structured documents.

### Gaps
- No primary source reached on the custom template builder syntax ("Heidi templates" language), the specialty count, or named note styles (SOAP and similar).

## Post-consult outputs (letters, coding, tasks, Ask Heidi, Evidence, patient context)

### Takeaway
Beyond the note, Heidi generates documents (referrals, clinical summaries) from tasks. It suggests ICD-10, SNOMED and regional codes, extracts and assigns tasks, runs the Ask Heidi assistant with Evidence (cited clinical Q&A), and uses patient profiles and past sessions as context.

### Cited Findings
- Free includes "Task management". "Ask Heidi" and "Patient & session linking" are limited on Free. "Coding", "Document & session sharing" and "Session status" are paid features. — [Heidi pricing](https://www.heidihealth.com/pricing)
- Coding: the changelog lists entries for "ICD-10 coding and more intelligent Context" and "Context upgrades and SNOMED coding" (undated), plus new billing codes. — [changelog index](https://heidihealth.com/changelog). EU codes CIM-10 France, CIM-10 Spain and ICD-10-GM were added in Feb 2026 (Settings → Coding). — [Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations)
- Tasks (2026-07-01): create tasks in a session, assign them to team members and set due dates. Suggestions link back to the patient discussion, and there is a team-wide Tasks dashboard. Team assignment needs a Practice or Enterprise plan. A referral or clinical summary can be generated from a task (all users). — [2026-07-01](https://www.heidihealth.com/changelog/june-2026)
- Heidi claims more than 400M follow-up tasks identified since Feb 2024 and about 10M per week. — [HLTH](https://hlth.com/insights/news/heidi-launches-autonomous-clinical-agents-to-automate-10m-weekly-tasks)
- Patient context: on desktop, patient documents can be attached as context, with a readiness drawer and session history (July 2026). "Walk in with the full picture: Patients and past sessions as context" was released 2026-08-05. Auto-linked recent sessions serve as context for new notes. — [2026-07-01](https://www.heidihealth.com/changelog/june-2026); [changelog index](https://heidihealth.com/changelog)
- **Heidi Evidence** (Feb 2026) gives plain-language clinical answers with inline citations and verbatim excerpts. Sources include guidelines, medicines references and research, and results are not sponsored. Regional guidance is prioritised. Named sources include HealthPathways, EMGuidance, MIMS, Vidal, NICE and BMJ Group, and Evidence is partly built on Anthropic Claude models. It is free for individual clinicians. — [Evidence launch blog](https://www.heidihealth.com/en-sg/blog/heidi-launches-evidence); [Feb 2026 changelog](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations)
- Heidi II press coverage names NEJM, Wiley, Cochrane and BMJ Group as evidence partners. — [HLTH](https://hlth.com/insights/news/heidi-launches-autonomous-clinical-agents-to-automate-10m-weekly-tasks)
- **Evidence in Ask Heidi** is in-session use: unlimited on Evidence Plus, Clinician, Evidence Team, Practice and Enterprise, and limited on Free. It is NOT available in the UK, EU or South Africa. Source Control (tailoring sources) is on paid Evidence plans. — [Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations)
- Evidence features include CPD/CME tracking (Free), a personal evidence library, team evidence guidelines and an org-wide library (paid), and live evidence suggestions (limited on Free). It reached mobile in March 2026. Bulk PDF upload to collections and saved chats also came in March 2026. — [pricing](https://www.heidihealth.com/pricing); [March 2026](https://www.heidihealth.com/changelog/heidi-updates-march-2026)
- Heidi acquired UK clinical AI company **AutoMedica** (MHRA AI Airlock pilot participant) to support Evidence. The dateline reads 2026-02-24, while the page header shows 2026-10-20, a conflict. — [Evidence launch blog](https://www.heidihealth.com/en-sg/blog/heidi-launches-evidence)

### Inferences
- Heidi is positioning as an "AI Care Partner" (scribe, evidence and actions), with Evidence as a free-tier acquisition funnel and paid upsell (Evidence Plus or Team).

### Gaps
- No primary detail found on patient-facing letters or explainers in 2026, beyond the multilingual patient education claim. CPT and MBS coding specifics were not confirmed in primary sources.

## Workflow: integrations, apps, API, team/admin features

### Takeaway
Heidi has an Integration Marketplace with 50+ listed EHR/PMS systems across ANZ, UK, US, CA, DE, SG, ZA and SA. These include deep Epic and Oracle Cerner integrations (Practice/Enterprise), an EHR-embedded widget, web, desktop (Mac/Windows), iOS, Android, and a partner API plus widget for embedding the scribe.

### Cited Findings
- The integrations page lists, among others: Epic, Oracle Cerner, athenahealth, eClinicalWorks, Veradigm, Altera (US); Best Practice, MedicalDirector, Genie, Zedmed, Cliniko, Halaxy, Nookal, MediRecords, Gentu (ANZ); EMIS, Medicus, TM3, WriteUpp, Semble (UK); Accuro (CA); medatixx, tomedo, T2med (DE); Plato, SGIMED (SG); Medis (ZA); KFSH (SA). Gmail, Google Workspace and M365 are also listed. — [Heidi integrations](https://www.heidihealth.com/integrations)
- The Integration Marketplace in settings has "20+ integrations", including widgets (Cera, MediRecords) and EHR connections (Epic, EMIS). The blog date is uncertain. — [Heidi blog](https://www.heidihealth.com/blog/beyond-scribe)
- **Oracle Health Cerner Millennium** integration (March 2026): capture inside the EHR, write back a finalised note or map it section by section to MPage components, and sync patient context at launch. It is live in PowerChart and FirstNet, for Practice and Enterprise. — [March 2026](https://www.heidihealth.com/changelog/heidi-updates-march-2026)
- The Epic integration expanded to mobile in March 2026 (search-result summary only, not verified on a primary page). — [search: managed change log march](https://www.heidihealth.com/managed-releases/managed-change-log-march)
- Mobile integrations (May 2026) let clinicians view appointments and push notes to the EHR from iOS and Android. Cliniko and Nookal are live first. — [May 2026](https://www.heidihealth.com/changelog/may-2026)
- "EHR integration add-on" is not included on Free. SSO, centralised billing, team management, guided onboarding, dedicated CSM, custom terms and hosting, and service availability are paid or enterprise features. — [pricing](https://www.heidihealth.com/pricing)
- Developer platform: Heidi offers a lightweight **Widget** for web EHRs and a full **API** (plus an SDK for telehealth and mobile) for partners. — [Heidi developers](https://www.heidihealth.com/developers); [developers FAQ](https://www.heidihealth.com/developers/faq). A third party describes endpoints under `/api/v2/ml-scribe/open-api/` (sessions, transcripts, consult notes, clinical codes, templates; API key to JWT), unverified. — [Jentic](https://jentic.com/apis/heidihealth.com/heidihealth.md)
- Vim partnership (Oct 2025) puts the Heidi scribe inside existing EHR workflows. — [Heidi blog](https://www.heidihealth.com/en-au/blog/vim-and-heidi-health)
- Team and admin features: Teams, single-patient team collaboration, an Assistant role (and "free assistant users" on paid plans), direct session sharing with View, Edit or Full Access (Practice+, web, March 2026), invitation resend, remote logout of members by Org Admins (Teams and Enterprise, July 2026), "log out everywhere", and session list search and filters. — [changelog index](https://heidihealth.com/changelog); [March 2026](https://www.heidihealth.com/changelog/heidi-updates-march-2026); [2026-07-01](https://www.heidihealth.com/changelog/june-2026); [May 2026](https://www.heidihealth.com/changelog/may-2026)
- Heidi publishes a separate "managed releases" change log for managed (enterprise) customers. — [managed releases](https://www.heidihealth.com/managed-releases/managed-change-log-july)
- Heidi II agents can navigate EMRs and other clinical software directly where no integration exists. — [IT Brief](https://itbrief.com.au/story/heidi-ii-expands-ai-scribe-into-clinical-admin-work); [Medical Republic](https://www.medicalrepublic.com.au/heidis-ai-agents-sidestep-emr-barriers/129487)

### Inferences
- Heidi's integration breadth across ANZ, UK and DE practice-management systems is a differentiator. Enterprise EHR (Epic, Cerner) is gated to the Practice and Enterprise tiers.

### Gaps
- No confirmation was found of a Chrome extension under that name (the floating window and EHR widget fill that role). No analytics or admin-dashboard details were found.

## Newer products 2025–2026 (Comms, Evidence, agents / Heidi II)

### Takeaway
2026 launches are Evidence (Feb), Comms (Feb), Remote hardware (Mar), floating window and Caller Briefing (May/Jun), Dictate, Tasks and PDF Forms (Jul), patient context (Aug), and **Heidi II** agentic platform with Routines (late Sep/Oct, changelog 2026-11-05). Funding: Series B of US$65M (Oct 2025, $465M valuation). Series C of US$100M at a US$900M valuation (Sep 2026).

### Cited Findings
- **Heidi Comms** (Feb 2026) handles inbound and outbound patient voice, text and chat, such as reminders, medication follow-ups and front-desk enquiries. It works with or without an EHR and every interaction is logged and summarised. It is available in AU, NZ, UK, CA and US only, demo-led. — [Feb 2026](https://www.heidihealth.com/changelog/heidi-updates-evidence-comms-and-more-customisations)
- AI-Powered Calls (Beta, opt-in) was the predecessor for adherence check-ins, reminders with rescheduling and post-visit instructions. — [Heidi blog](https://www.heidihealth.com/blog/beyond-scribe)
- **Caller Briefing** (May 2026) gives front desk staff the caller's name, reason for calling and prior interactions before they answer. All Comms customers can use it once enabled by the Comms team. — [May 2026](https://www.heidihealth.com/changelog/may-2026)
- **Heidi II** (launched about 2026-09-29) turns the scribe into an agentic system. Agents act on follow-up tasks across EHRs, PMS, patient portals and email: referral management, chart prep for a full schedule, overdue screening and vaccination flags, population health reviews and outreach. Natural-language tasks or pre-built **Routines** run on a schedule across patient lists, for one clinician or a whole practice. Clinicians must approve prescriptions, clinical decisions and outbound communications. It rolled out in English and French and is not available in the UK or EU. It is limited to "certain regions and subscription types". — [HLTH](https://hlth.com/insights/news/heidi-launches-autonomous-clinical-agents-to-automate-10m-weekly-tasks); [IT Brief](https://itbrief.com.au/story/heidi-ii-expands-ai-scribe-into-clinical-admin-work); [Fierce Healthcare](https://www.fiercehealthcare.com/ai-and-machine-learning/heidi-launches-new-platform-tackle-administrative-work-ai-agents); [HIT Consultant 2026-10-02](https://hitconsultant.net/2026/10/02/heidi-ii-launches-autonomous-clinical-agents-to-execute-10m-weekly-visit-tasks/)
- Changelog 2026-11-05: "Hand over the admin around your visits: Heidi II and a refreshed Scribe layout". — [changelog index](https://heidihealth.com/changelog)
- Paid seats get a monthly Agent usage allowance and Free gets a smaller weekly one. Scribing and Evidence queries do not draw from it. — [pricing FAQ](https://www.heidihealth.com/pricing)
- Series B: US$65M led by Point72, with Blackbird, Headline and Latitude, at a US$465M valuation. Total funding is about US$100M (Oct 2025). — [Business Wire](https://www.businesswire.com/news/home/20251005012225/en); [Bloomberg](https://www.bloomberg.com/news/articles/2025-10-06/ai-health-startup-heidi-gets-point72-funds-at-465-million-value). Series C: US$100M at a US$900M valuation (Sep 2026), plus US$240M of non-dilutive capital. — [HIT Consultant](https://hitconsultant.net/2026/09/22/heidi-secures-340m-series-c-general-catalyst-ai-care-partner-clinical-agents/); [Fierce Healthcare](https://www.fiercehealthcare.com/ai-and-machine-learning/heidi-lands-340m-build-ai-care-partner-clinicians); [Sacra](https://sacra.com/c/heidi-health/)

### Inferences
- Heidi's 2026 arc is scribe → evidence → comms → agents (Heidi II). The UK and EU are excluded from agentic features and from Evidence in Ask Heidi, which suggests regulatory gating.

### Gaps
- No dedicated nurse or allied-health product was found (specialty options exist). The body of the Heidi II changelog post (2026-11-05) was not retrieved.

## Pricing tiers

### Takeaway
The current tiers are **Free, Clinician, Practice, Enterprise**, plus Evidence-only plans (Evidence Plus, Evidence Team). The older "Pro" name still appears in Feb 2026 changelog text. The official page shows no prices; third-party figures conflict.

### Cited Findings
- Tiers: Free ("Get Heidi free"), Clinician (14-day trial), Practice (14-day trial or talk to sales), Enterprise (talk to sales). — [Heidi pricing](https://www.heidihealth.com/pricing)
- Free includes: unlimited transcription, standard templates, task management, unlimited Evidence answers with citations, CPD/CME tracking and flexible data retention. Ask Heidi, advanced templates, patient and session linking, patient-context-aware Evidence and live suggestions are limited. Excluded on Free: coding, sharing, session status, assistant users, team templates, EHR add-on, SSO, premium evidence sources and team management. — [Heidi pricing](https://www.heidihealth.com/pricing)
- Third-party prices: Clinician at about US$150 per user per month billed annually ([Commure](https://www.commure.com/blog-scribe/heidi-health-review), [Capterra](https://www.capterra.com/p/10017474/Heidi/)), conflicting with US$110 ([G2](https://www.g2.com/products/heidi-health/pricing)). Practice at about US$180 per user per month. Evidence Plus at US$40 per user per month ([Capterra](https://www.capterra.com/p/10017474/Heidi/)) or US$30 ([usagepricing](https://usagepricing.com/blueprint/heidi-health)). The legacy Pro plan was US$1,080 per year ([AWS Marketplace](https://aws.amazon.com/marketplace/pp/prodview-m6a4kvrjulsd4)).

### Inferences
- The free tier is unusually generous (unlimited scribing and Evidence). Monetisation is through coding, team and EHR features, and agent usage.

### Gaps
- No official per-tier price, and the exact feature mapping for Clinician, Practice and Enterprise could not be parsed from the pricing page layout.
