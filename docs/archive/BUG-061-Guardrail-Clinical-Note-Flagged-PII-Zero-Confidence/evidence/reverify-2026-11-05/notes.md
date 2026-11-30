# BUG-061 / GitHub #61 re-verification (build ddcbf4dce)
- Date: 2026-11-05 (written 2026-11-05T11:51:50Z). Tenant: ArcaAI UAT. URL: https://admin.taphuynh.dev/playground/llm, Guardrails tab, "Analyze text".
- Input: exact clinical note from the issue. First attempt was discarded (text was appended to the previous payload by a failed select-all and Analyze was not run); page reloaded and the note run once, clean.
- Result: "Allowed", 3 checks: Jailbreak detection Pass 0%; Prompt safety Pass 0%; Prompt toxicity Pass 1%. No pii_detected issue, no Unsafe verdict, no 0% flag. evaluation 01a1ab8c-a383-7cf7-90e5-5c565a792748.
- Caveat: this panel ran no PII check at all (only 3 safety checks), so absence of pii_detected is not proof of PII scoring.
- Verdict: PASS against the stated expectation (with caveat).
