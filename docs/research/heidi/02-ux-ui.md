# Heidi Health — UX/UI of the clinician product (as of 2026-12-01)

> Status: research (2026-12-01). Point-in-time competitor research from public sources; most Heidi figures are vendor-reported. Not authoritative for HOPE code. Index: [README.md](./README.md).

Source caveat: Heidi's help centre (support.heidihealth.com) is the primary source; many older heidihealth.com/guides URLs now 308-redirect into it. Help articles show "Updated over 2 weeks ago" rather than absolute dates; dates below come from article stamps, screenshot filenames or changelog entries. Competitor blogs (Commure, Veroscribe, Lyrebird, Freed, DeepCura) are flagged as non-neutral.

## Session flow: start → capture → generate → review/edit → export

### Takeaway
Heidi uses one linear session per encounter. The clinician can add patient details and context first, then press a green "Start Transcribing" button. A consent pop-up appears if the org turned it on, and a green waveform plus a timer show recording. The clinician can pause and resume, and stopping produces a templated note in "a few seconds". The note is then reviewed against the Transcript tab, refined through detail-level, template swap, dictation and the Ask Heidi chat, and exported by copy-paste, PDF/Word or email. Detected follow-ups go into a Tasks panel.

### Cited Findings
- Before the session: create a patient profile, upload context (triage note, referral letter, prior correspondence, results) that Heidi "reads with the transcript", and confirm the green waveform beside the transcribe button shows the mic is capturing audio — [Complete your first session, help article dated 2026-07-23](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)
- Start: click the green "Start Transcribing" button. If the org enabled "Require Patient Consent", a pop-up checkbox must be confirmed before continuing. The waveform and timer show active transcription — [same](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)
- Pause pattern: pause, let the patient leave, then resume to add private details such as a differential before generating the note. Clinicians are told to verbalise exam findings, because "Heidi only documents what it hears", and to list everyone in the room in the context window so speech is attributed correctly — [same](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)
- Generation: after finishing, Heidi "generates the note in the selected template in a few seconds". No independent timing measurement was found — [same](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)
- Capture modes: the green button starts transcription, or the clinician can select dictation mode — [Getting started with Heidi](https://support.heidihealth.com/en/articles/14648425-getting-started-with-heidi). The multi-device article names the modes "Transcribe", "Session Dictation" and "Inline Dictate" (in Context), and notes that "Session mode can't be switched after a session starts" — [Using Heidi across multiple devices](https://support.heidihealth.com/en/articles/13679763-using-heidi-across-multiple-devices)
- Consent without a mandate: in jurisdictions where consent isn't mandated Heidi still recommends it, provides patient info sheets and consent forms, and has a settings option to remind the clinician about consent at session start. Medinet's integration shows a Yes/x consent pop-up, and if the patient declines Heidi can be used "like a normal dictation service" — [Heidi FAQs](https://support.heidihealth.com/en/articles/9670767-faqs); [Medinet help](https://medinet.freshdesk.com/support/solutions/articles/203000056537-heidi-voice-transcription-)
- Label drift: the older handbook says "New session" in the sidebar, then "Start transcribing", then "Stop transcribing" in the top-right corner, while a US guide says "Start Recording" — [Heidi handbook (older)](https://intercom.help/heidi-health-handbook/en/articles/9993920-transcribe-your-first-session); [US quick start](https://www.heidihealth.com/en-us/guides/get-started-with-heidi/quick-start-faqs)
- Review: check details, history, meds, allergies, exam and plan, and verify against the Transcript tab. If profile updates are detected (demographics, allergies, past history, meds), Heidi raises a notification on the patient profile to accept them — [Complete your first session](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)
- Editing affordances:
  - Scribe settings detail level: Brief / Goldilocks / Detailed / Super Detailed, with the note regenerating in real time
  - Template swap and regenerate
  - Dictation tool to speak edits into the note
  - "Ask Heidi" chat bar for style edits, clinical questions, guideline checks and calculations, after which the note regenerates
  — [same](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)
- Tasks: detected follow-ups (referral letters, patient explainers, GP letters, orders) appear in a Tasks panel and can be ticked off. Outstanding tasks also live under Tasks in the left menu — [same](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session). Tasks shipped in the July 2026 release with due dates, team assignment (Practice/Enterprise plans) and document generation from a task — [Changelog June/July 2026](https://www.heidihealth.com/changelog/june-2026)
- Export: copy-paste into the EMR, export to PDF or Word, or email from Heidi. Support uses the three-dots menu, then "Copy Session ID" — [Complete your first session](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)
- Version history and shared sessions shipped on 2026-04-30. PDF Forms and "Dictate anywhere" shipped on 2026-07-01 — [Heidi changelog](https://www.heidihealth.com/changelog)
- Mobile: three-dot session menu, then "Regenerate output/note" — [Using Heidi across multiple devices](https://support.heidihealth.com/en/articles/13679763-using-heidi-across-multiple-devices)

### Inferences
- The core loop is "set context first, capture, then let regeneration absorb all edits". Global controls (detail level, template, chat) regenerate the whole note instead of editing it locally, which may explain user complaints about repeated regenerations.
- Pause-and-resume after the patient leaves is a deliberate pattern for documenting private reasoning.

### Gaps
- I found no source documenting regenerate-one-section, or highlights that link note sentences to transcript spans. A targeted search found no evidence of a note-to-transcript highlight feature.
- I found no independent measurement of generation latency. The only figure is the vendor's "a few seconds".
- There is no detailed description of a pause button label or icon, or of recording-indicator behaviour on mobile, such as background recording or lock-screen indicators.

## Layout and information architecture

### Takeaway
"Heidi II" (changelog 2026-11-05) restructured the app around a Home screen. Home shows today's sessions and open tasks, and holds a unified chat with a mini-player for the active session. A left menu holds Scribe at the top, then Tasks, Template library, Settings and a notifications bell. A session window has Context, Note and Transcript tabs, plus a template picker that defaults to the user's template and can search the community library.

### Cited Findings
- Heidi II: Home shows today's sessions and patient open tasks, with "One Chat for both questions and search". "Scribe sits at the top of the left-hand menu". Other menu items are Tasks, Template library and Settings. Routines and Evidence are reached from Home, and Evidence also from the **+** button or the top-left menu. Screenshot filenames suggest capture around 2026-09-28 — [Getting started with Heidi](https://support.heidihealth.com/en/articles/14648425-getting-started-with-heidi)
- The changelog entry for 2026-11-05 reads "Hand over the admin around your visits: Heidi II and a refreshed Scribe layout". The 2026-10-08 entry is "Find templates at a glance and work in a clearer Heidi". The 2026-09-07 entry, "preview files and find any session in seconds", covers file preview and session search — [Heidi changelog](https://www.heidihealth.com/changelog)
- Session tabs:
  - **Context:** upload results, correspondence and prior notes, write free-text pre-session notes, and list the people in the room
  - **Note:** the generated note
  - **Transcript:** the full transcript
  — [Getting started](https://support.heidihealth.com/en/articles/14648425-getting-started-with-heidi)
- Patient context: "Patients and past sessions as context" shipped 2026-08-05 — [changelog](https://www.heidihealth.com/changelog). Desktop has a patient drawer for attached documents — [Changelog June/July 2026](https://www.heidihealth.com/changelog/june-2026)
- Template picker: the default template auto-loads, and the user can switch at any time or search the community library. The Template library holds personal templates and the template builder — [Getting started](https://support.heidihealth.com/en/articles/14648425-getting-started-with-heidi)
- The active-session mini player sits on Home "above the chat" and is used to end an in-progress transcription — [Multi-device article](https://support.heidihealth.com/en/articles/13679763-using-heidi-across-multiple-devices)
- The notifications bell in the side menu opens a panel without leaving the session or task list — [Changelog June/July 2026](https://www.heidihealth.com/changelog/june-2026)
- Ask Heidi can be used during a session for general information, or after recording to change the note or generate more content. It draws on the transcript, notes and past visits — [Ask Heidi product page](https://www.heidihealth.com/product/ask-heidi). Clinical answers carry clickable inline citations — [What is Ask Heidi](https://intercom.help/heidi-health/en/articles/8974408-what-is-ask-heidi)
- Speaker-labelled transcripts are available in the Transcript tab — [Heidi help (via search summary)](https://intercom.help/heidi-health/en/articles/9392602-how-do-i-use-heidi)
- Copy-to-EHR: copy-paste is the baseline. The Chrome extension's section paste into an EHR needs a paid ("Together") tier — [Where can you use Heidi](https://www.heidihealth.com/guides/get-started-with-heidi/where-can-you-use-heidi). Commure (a competitor, 2026-03-11) says that on the Clinician plan the note "still requires manual transfer" and that push-to-chart needs the Practice tier or above — [Commure review](https://www.commure.com/blog-scribe/heidi-health-review)
- Lyrebird (a competitor) contrasts its own one-click launch from the Bp Premier toolbar with Heidi, which in its account requires switching to a separate app — [Lyrebird vs Heidi](https://www.lyrebirdhealth.com/au/comparison/lyrebird-vs-heidi)

### Inferences
- The IA is moving from a "session list + note editor" scribe toward a chat-centred "AI Care Partner" hub (Home, Chat, Tasks, Evidence, Forms). Scribe becomes one module.
- Context-before-capture (the Context tab plus patient profiles) is a first-class step, unlike pure "press record" scribes.

### Gaps
- No current screenshot description of the session-list sidebar (grouping, search, status badges) was found. The Heidi II article does not describe it.
- I couldn't confirm a regenerate-section control or inline-editor details (rich text, per-section copy buttons). The iOS toolbar toggles between formatted and plain text ([changelog](https://www.heidihealth.com/changelog/june-2026)), but web editor specifics are undocumented in the sources I read.

## Multi-device: web, desktop, mobile, Chrome extension, hardware

### Takeaway
Heidi runs on web, desktop (macOS/Windows), iOS/Android and a Chrome extension, plus a "Heidi Remote" hardware microphone. Sessions sync through the account. Handoff between devices is manual: stop on one device, wait for the note to save, then tap "Resume" on the other. Only one session can be transcribing at a time.

### Cited Findings
- Platforms: browser, desktop app, mobile app and Chrome extension. Sessions sync to the account, mobile works offline and syncs on reconnect — [Where can you use Heidi](https://www.heidihealth.com/guides/get-started-with-heidi/where-can-you-use-heidi); [Heidi app](https://intercom.help/heidi-health/en/articles/9908824-heidi-app)
- Handoff steps:
  - Stop transcription on device 1 and wait for the note to generate and save, then tap "Resume" on device 2. The new content is appended to the session.
  - Device 1 may need a refresh, or a sign-out and back in.
  - Starting on device 2 while device 1 is still transcribing "can cause conflicts and sync failures".
  - If the error "Transcription already in progress" appears, end the session from the Home mini player.
  - Zoom or Teams can interrupt the mic.
  — [Using Heidi across multiple devices (screenshots dated 2026-02-10)](https://support.heidihealth.com/en/articles/13679763-using-heidi-across-multiple-devices)
- Desktop app: compatible with most modern Windows and macOS machines, and needs manual updates, unlike the web app — [Desktop application](https://support.heidihealth.com/en/articles/10060391-desktop-application). The site promo reads "Heidi Desktop goes where the browser can't" and offers dictation anywhere on screen, telehealth audio capture and no second login — [Heidi changelog page](https://www.heidihealth.com/changelog)
- Desktop "Dictate" (v2.4.0+): hold a hotkey and text appears at the cursor in any app. It offers 90+ languages, custom shortcuts, tone adaptation per app and hands-free formatting commands — [Changelog June/July 2026](https://www.heidihealth.com/changelog/june-2026)
- A floating window shipped in the 2026-06-03 release, alongside 16 languages and Caller Briefing. I could not fetch the details — [Heidi changelog](https://www.heidihealth.com/changelog)
- iOS app "Heidi — AI Care Partner":
  - Rating 4.7 from 2.6K ratings, version 3.16.1 (previous 3.16.0 on Nov 19), needs iOS 17+
  - Runs on iPhone, iPad and Vision Pro
  - Offers real-time transcription and offline continuation with sync, plus Heidi Evidence
  - Supports English plus 17 other languages
  — [App Store](https://apps.apple.com/us/app/heidi-ai-medical-scribe/id6504471106)
- Heidi Remote: sessions recorded with Remote show a badge in the session header on iOS and Android. Android has a configurable inactivity timeout of up to 30 minutes — [Changelog June/July 2026](https://www.heidihealth.com/changelog/june-2026). A one-tap "sign out of all devices" option was available on web and Desktop in May 2026, with mobile to follow — [Changelog May 2026 (HK)](https://www.heidihealth.com/en-hk/changelog/may-2026)
- The Chrome extension is free. Free accounts get the same 10 Pro actions per month — [Where can you use Heidi](https://www.heidihealth.com/guides/get-started-with-heidi/where-can-you-use-heidi). The extension help article redirect-looped and could not be fetched.

### Inferences
- Handoff is account sync, not a live session transfer. The ordering rule (wait for save before resuming) is a known fragility and matches complaints about lost sessions.

### Gaps
- Chrome extension UI (side panel vs overlay, field autofill) could not be verified because the article failed to load.
- The Google Play rating was not retrieved.

## Onboarding and personalisation

### Takeaway
First-run centres on a "complete your first session" walkthrough and an auto-loaded default template. Personalisation covers:
- detail level and style defaults
- the template library and builder, plus a community library
- Memory (Find & Replace rules, Snippets)
- data-retention settings
- opt-in Heidi Labs
- dark mode
- many languages

Whether Heidi learns from edits is disputed: a user says the scribe can be tuned to their style, while a competitor says templates are static.

### Cited Findings
- Settings: Memory (Find & Replace rules, Snippets), Data Management (automatic session deletion, dictation playback), Default Scribe settings (detail level and style), Heidi Labs (beta toggles) — [Getting started](https://support.heidihealth.com/en/articles/14648425-getting-started-with-heidi)
- Dark mode on Heidi Web is switched between Light and Dark from the account menu (2026 release) — [Changelog June/July 2026](https://www.heidihealth.com/changelog/june-2026)
- Languages: 16 languages (2026-06-03 release) — [changelog](https://www.heidihealth.com/changelog). The App Store lists English plus 17 others, including Arabic, Japanese, Korean and Chinese — [App Store](https://apps.apple.com/us/app/heidi-ai-medical-scribe/id6504471106). Help articles are localised (nb, nl, pl, pt, ja) — [e.g. Norwegian](https://support.heidihealth.com/nb/articles/14648439-fullfore-din-forste-okt)
- In-app 24/7 chat support is reached from the bottom-left icon — [FAQs](https://support.heidihealth.com/en/articles/9670767-faqs)
- Style learning: a Trustpilot user (2026-09-09) said the scribe can be tuned to their writing style — [Trustpilot](https://www.trustpilot.com/review/heidihealth.com). Commure (a competitor) says templates "stay static and do not learn from each clinician's edits" — [Commure](https://www.commure.com/blog-scribe/heidi-health-review). These two conflict.
- Onboarding friction: a Trustpilot reviewer says an onboarding webinar didn't answer their questions (2026-09-04). Another waited weeks for help with a custom template (2026-08-05) — [Trustpilot](https://www.trustpilot.com/review/heidihealth.com)

### Gaps
- I found no first-run wizard details (specialty selection, template recommendation, mic test).
- I found no accessibility statement or WCAG conformance claim.

## Visual design language, tone and trust signals

### Takeaway
The marketing tone is warm and relief-centred ("Relief in every visit", "The AI Care Partner for clinicians"). Trust signals are compliance pages (HIPAA, GDPR, AU/NZ, UK, Canada), a Trust Center, a status page, a live visit counter, institutional logos, and in-product consent prompts. I could not verify exact colours or typography from text sources.

### Cited Findings
- Homepage copy includes "Relief in every visit", "The AI Care Partner for clinicians" and "Patient notes, handled". CTAs are "Get Heidi free" and "Book a demo". The page shows a live counter, "3,251,537 patient visits this week", plus logos (Bupa, University of Queensland, Ohio State University) and compliance pages with a Trust Center and status page — [heidihealth.com](https://www.heidihealth.com/)
- App Store compliance claims: HIPAA, GDPR, PIPEDA, NHS, APP, ISO 27001 — [App Store](https://apps.apple.com/us/app/heidi-ai-medical-scribe/id6504471106)
- In-product UI cues: a green start button and green waveform for recording state — [Complete your first session](https://support.heidihealth.com/en/articles/14648439-complete-your-first-session)
- Rebrand positioning from "AI scribe" to "AI Care Partner" — [App Store](https://apps.apple.com/us/app/heidi-ai-medical-scribe/id6504471106); [homepage](https://www.heidihealth.com/)
- Vendor statements that frame the product as experimental: in replies on Trustpilot, Heidi says it is used as an experimental tool, "not to replace conventional documentation yet" — [Trustpilot via search summary](https://www.trustpilot.com/review/heidihealth.com?page=2)

### Gaps
- Exact brand palette, typefaces and component style could not be read from text fetches. Screenshot or CSS inspection is needed.
- I found no PHI notice wording beyond consent prompts and data-retention settings.

## User sentiment on UX

### Takeaway
Sentiment splits sharply by source:
- App-store and G2 ratings are high (iOS 4.7 from 2.6K ratings; G2 about 4.9 from a very small sample).
- Trustpilot is middling (about 3.3–3.5 from about 509 reviews).
- Praise centres on time saved, templates, offline mobile use and device sync.
- Complaints in mid–late 2026 centre on reliability: lost notes or sessions, glitches, repeated regenerations, dictation accuracy, battery and heat, headset audio. Others cite free-tier limits and upselling, and slow support.

I found no first-hand Reddit threads.

### Cited Findings
- Trustpilot: TrustScore 3.5 (also shown as 3.3) from 509 reviews, split 73% five-star and 8% one-star — [Trustpilot](https://www.trustpilot.com/review/heidihealth.com)
- Praise on Trustpilot:
  - Time savings (2025-12, 2026-07-29)
  - Offline use in rural areas plus laptop/phone sync (2026-09-04)
  - Style tuning (2026-09-09)
  - PMS integration (2026-08-17)
  — [Trustpilot](https://www.trustpilot.com/review/heidihealth.com)
- Complaints on Trustpilot:
  - The stop button disappears after generation, and output has to be regenerated repeatedly (2026-10-14)
  - Hardware-linking problems and headset distortion (2026-07-20)
  - An update made voice recognition "nearly unusable" (2026-08-03)
  - Entire notes vanished (2026-06-09), and a long session was not saved (2026-07-06)
  - A week-long lockout (2026-07-13)
  - A Remote device failed to hold charge (2026-08-24)
  — [Trustpilot](https://www.trustpilot.com/review/heidihealth.com)
- Pricing and support complaints on Trustpilot:
  - Pushed to a higher tier (2026-08-05)
  - Referral and discount disputes (2026-08-08)
  - No phone line and slow chat (2026-09-04)
  Support is also praised in other reviews (2026-09 to 2026-11) — [Trustpilot](https://www.trustpilot.com/review/heidihealth.com)
- App Store reviews:
  - Praise that it "seemed to click the quickest" for a surgeon; the main error is forgetting to start recording
  - Complaint that dictation of acronyms and dates is poor, the app runs hot and drains battery, and snippets degraded after updates (Jun 1)
  - Complaint that notes fail to load with headphones and free-tier quality has dropped (2025-06-24, dated)
  — [App Store](https://apps.apple.com/us/app/heidi-ai-medical-scribe/id6504471106)
- G2: very few reviews. Praise covers time saved and specialty abbreviations, and the only con is cost for small practices — [G2](https://www.g2.com/products/heidi-health/reviews). Softwarefinder rates it 3.7 from 40 reviews, with complaints mostly about price — [Softwarefinder](https://softwarefinder.com/emr-software/heidi-health-ai/reviews)
- Free tier: Commure (a competitor) says "Ten Pro Actions per month runs out quickly" — [Commure](https://www.commure.com/blog-scribe/heidi-health-review)
- Note style: Freed (a competitor) claims Heidi notes read like "long-form write-ups" compared with Freed's "clinic-ready" notes — [Freed vs Heidi](https://getfreed.ai/resources/freed-vs-heidi-comparisons)
- Reddit (second-hand only):
  - Veroscribe (a competitor) says r/medicine and r/emergencymedicine threads flag hallucinations in longer or complex visits — [Veroscribe](https://www.veroscribe.com/blog/heidi-health-review-2026)
  - DeepCura (a competitor) says Heidi "dominates" Reddit threads about free or budget scribes — [DeepCura](https://www.deepcura.com/resources/best-ai-medical-scribe-reddit)
  - I could verify neither claim.
- An independent review says Android complaints are more frequent than iOS ones — [Plaud blog (via search summary)](https://www.plaud.ai/blogs/articles/heidi-ai-scribe-review)

### Inferences
- The UX pain points cluster around state management: recording, saving and sync. Examples are vanished notes, the "already in progress" conflict, a disappearing stop button and regenerate loops. They do not cluster around layout. This matches the fragile device-handoff rules in the help centre.
- Tier gating (Pro actions, EHR paste) is part of the experienced UX and drives negative sentiment among solo clinicians.

### Gaps
- Searches did not return direct Reddit or YouTube content. Sentiment from r/GPUK, r/AusMedicine and r/nursing is unverified.
- I did not retrieve a Capterra rating (pages conflict or show 0 reviews) or a Google Play rating.
