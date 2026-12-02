# Existing tickets by topic (scout, dev-2.3, 2026-11-02; docs/archive not read, statuses unverified beyond README line)

| Topic | Ticket / commit | Status | Relevance |
|---|---|---|---|
| Provenance, Earlier record | docs/implementation/TASK-1096-Postpass-Defect-Fixes (D1 label collision, D2 record guard); commit 2d7682ab2 | Review | same mechanism |
| | TASK-1095-Note-Quality-Experiments | Review | research origin |
| | TASK-1097-Model-Authored-Note-Defects (M3 existing med "started") | Pending | adjacent |
| | BUG-413-Revisit-Note-Citation-Collision | Review | same defect (carried notes cited with current labels) |
| | BUG-094-Revisit-Coverage-False-Safety-Critical-Gap | Review | adjacent |
| | TASK-1107-Note-Prompt-And-Schema-Alignment; commit 2543cf0dd | Review | adjacent |
| | TASK-1111-Case-Note-Coverage-Warning | Review | adjacent |
| Demographics | commit 5c595fd1c (TASK-983 requiredVariables) | n/a | no ticket for demographics |
| Injection, other patient | BUG-060-Guardrail-Prompt-Injection-Reported-Safe; commits 6986824be (TASK-777), 20355d490 (TASK-799 PHI boundary) | BUG-060 In Progress | adjacent; none for patient mix-up |
| NER | BUG-062-Medical-NER-Homonym-False-Labels | Completed (known limitation) | same area |
| ASR | BUG-064 (bb72c94cb control-token strip), BUG-065 (856a9db48 banner) | Review | same defect |
| | BUG-067 (e3e6ca750, TASK-985 repeat guard) | In Progress | hallucination |
| | BUG-010-Language-Mode-Intermittent-Load | Completed | adjacent |
| STT streaming | BUG-066 (70f778592, b5c1cfa95) | Review | same area; BUG-042 Completed, adjacent; 975be5f75 (TASK-999) |
| Consultation stop/summary | 019ef0823 (TASK-1101 L4 typed CONSULTATION_NOT_STOPPED), archived (49747533c); hub alaas-fu-ticket-residuals.md | closed | same area |
| Review gate, Sign to EMR | TASK-1068-ALaaS-Redesign-E2E-Fixes (Sign to EMR scenario); 11be76da5 (TASK-1045 PENDING_REVIEW); f73041c51 | Review | adjacent |
| | TASK-1072-Post-Reset-Guardrail-Blocks-And-Holds | In Progress | adjacent; TASK-1103 EMR-sync 6120b0567, archived |
| Reference set | TASK-1102-Visit-Typed-Template-Resolution (2589cba6b), Completed; TASK-1036 (3edd34a4f), Review | adjacent |
| Long-running, capacity | TASK-1069-Note-Generation-Performance (Pending; 120 s timeout); TASK-1098-Platform-Scaling-100-Concurrent (In Progress); TASK-1091-Pre-Summary-Progressive-Streaming (Review); TASK-1113-LMStudio-llmster-0.0.27 (In Progress; 27d210a3e) | adjacent |
| Screening | TASK-1085-Test-Unsaved-Prompt | Review | adjacent; none for PROMPT_SCREENING_REFUSED |
| Agent authoring | 79de7ea71, 790f7effb (TASK-1035), 12c619f8d (TASK-890/L0), e529ba565 (TASK-1036, Review), 5c595fd1c (TASK-983/J), fb275a713 (TASK-890) | varies | same symbols |
| Agent Studio | TASK-1114 archived (babf4f38f); hub task-1114-fu-agent-run-trace-fidelity.md, -run-history-call-fields.md, -e2e-seed-gaps.md, -composed-prompt-timing.md, open; TASK-1086-Agent-Run-History, TASK-1085 Review | same area |
| Service accounts | TASK-1070-Service-Accounts-Console (Review); f04cfa347, 25d761572 (TASK-1006), 0f7186435; hub alaas-fu-test-infra.md | adjacent |
| ALaaS broker | TASK-1090-ALaaS-Web-Client-Security (Blocked, owner hold 2026-10-21); TASK-1068; hub alaas-fu-owner-decisions.md (TASK-1117) | adjacent |
| Codegen | 12bc2086a (TASK-982), f5fd06b8d (TASK-1085), 74f2ddf36 (TASK-1084) | adjacent |
| Console | 818cc5000 (TASK-973 L1); patientDisplay e6db06186, 13cf539d3 (TASK-1104), hub alaas-fu-ticket-residuals.md; 3f0cb4354 (TASK-1069 If-Match) | adjacent |

Hub items: /Users/taphuynh/agent-hub/work/hope-v2/items/ (alaas-fu-*, task-1114-fu-*).
