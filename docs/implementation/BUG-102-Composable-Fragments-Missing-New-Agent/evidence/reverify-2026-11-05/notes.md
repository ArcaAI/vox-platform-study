# BUG-102 / GitHub #102 re-verification (build ddcbf4dce)
- Date: 2026-11-05 (written 2026-11-05T11:51:50Z). URL: https://admin.taphuynh.dev/agents, New agent wizard, step 2 Model & prompt.
- Tenants: ArcaAI UAT (working tenant), then BCMCH (working tenant switcher; wizard opened, NOT saved).
- Steps: switch tenant; New agent; name/slug zz-reverify-102 (typed only to reach step 2); Next; Instruction source shows Approved prompt template + Inline system prompt; click Advanced options; select Composable fragments; select Inline; select Composable fragments again.
- Observed: after Advanced options, "Composable fragments (conditional)" is listed. Selecting it shows "Fragments (0/16)" + Add fragment. After switching to Inline the option stays listed; reselecting works. Same in BCMCH.
- Verdict: PASS (both tenants). No agent created or saved; wizard discarded by reload.
