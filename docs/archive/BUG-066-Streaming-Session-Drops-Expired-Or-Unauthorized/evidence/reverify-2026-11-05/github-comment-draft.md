**Fixed and re-verified on the dev cluster, at gateway level.** A dropped stream now resumes instead of ending with an expired or unauthorized error.

- Commits: `bff322646`, `b26e04c1f`, `3a04b74b7`
- Resume inside the grace period (session `01a1ab8b-c84e-743e-8b7b-033c6bcfed87`): socket dropped after 38 s, ticket refreshed 3.3 s later, session resumed from sequence 63, 45 s more streamed, 0 error frames. It crossed the 30 s ticket lifetime over an 86 s session. Job completed.
- Past the grace period (session `01a1ab8b-02d5-7dc6-a049-f3f00617ea1a`): finalized 15.1 s after the drop with reason "grace window expired". Job completed.
- Not covered: the console's own session screen (a raw WebSocket client was used) and sessions as long as the original report.

![Both jobs done](01-arcaai-uat-transcription-jobs-both-done.jpg)

Repo `arca/hope-v2`, branch `dev-2.3`. Re-verified 2026-11-05 on the current dev deployment at `admin.taphuynh.dev`: `ddcbf4dce` (`dev-ddcbf4dc`, pipeline #1090).
