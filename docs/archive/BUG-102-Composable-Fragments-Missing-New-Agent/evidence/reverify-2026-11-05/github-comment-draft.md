**Fixed and re-verified on the dev cluster.** Composable fragments can be selected again when creating an agent, under Advanced options in Instruction source.

- Commits: `3a2447fab`, follow-up merge `9d5083c69`
- ArcaAI UAT: the option appears under Advanced options, shows the fragment editor when selected, and stays available after switching away and back.
- BCMCH: same result. The wizard was opened but nothing was saved.
- Not re-run today: publishing a fragments agent (done in the 2026-11-05 TASK-1157 pass).

![ArcaAI UAT](01-arcaai-uat-advanced-expanded-composable-option-visible.jpg)
![Fragment editor](02-arcaai-uat-composable-fragments-selected.jpg)
![BCMCH](05-bcmch-advanced-expanded-composable-option-visible.jpg)

Repo `arca/hope-v2`, branch `dev-2.3`. Re-verified 2026-11-05 on the current dev deployment at `admin.taphuynh.dev`: `ddcbf4dce` (`dev-ddcbf4dc`, pipeline #1090).
