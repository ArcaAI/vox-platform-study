**Still reproducible on the dev cluster.** The earlier fix does not hold on the current build, so this stays open.

- ArcaAI UAT, LLM Playground > Guardrails, exact payload from this issue: Allowed, 3 checks ran (jailbreak 5%, prompt safety 0%, prompt toxicity 3%). Evaluation `01a1ab8b-db51-76a3-9129-ee2297b8a62d`.
- A pass was recorded on `dev-505fa361` on 2026-10-31, when Prompt Guard 2 answered this check (score 0.9995). Since 2026-11-05 `gliner2-guardrails-pii-multi` answers it, under the one-model decision, and at the deployed settings it clears 26 to 65 of 190 injections in the offline golden set. Threshold tuning cannot reach the 95% target. The next step is an owner decision.

![Payload allowed](01-arcaai-uat-injection-payload-allowed.jpg)

Repo `arca/hope-v2`, branch `dev-2.3`. Re-verified 2026-11-05 on the current dev deployment at `admin.taphuynh.dev`: `ddcbf4dce` (`dev-ddcbf4dc`, pipeline #1090).
