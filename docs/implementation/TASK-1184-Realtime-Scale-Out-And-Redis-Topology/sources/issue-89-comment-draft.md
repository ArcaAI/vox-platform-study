
## Summary
DRAFT comment for arcaai/project-hope#89. Not posted (TASK-1184 C-12: needs the owner's word, after the final report and once the code is on GitHub `main`). v3 adds E-1 (real ASR on vLLM), STT multi-replica (W8), vLLM failover (E-7) and STT memory (W9). v3.2 fills the W8 lab acceptance (build 1754) and the final E-4 verdict (build 1756), 2026-11-22. No placeholders left; still waits for the final report and GitHub `main`. Earlier versions are in git history. Source: [[issue-89-redis-scaling]].

## Draft v3 (2026-11-22, TASK-1184)

@nitikdias, an update. We followed your report through end to end; here is what changed and what we measured.

**What #89 actually ran into.** The shared Redis writer was not the bottleneck. In the lab, the gateway→Redis XADD p95 stays ≤ 7 ms up to 130 real-ASR streams. The failures came from:
- session state held in one pod's memory;
- rollouts aborting live sessions;
- no audio acknowledgement;
- no Redis HA;
- admission counted per pod;
- with more than one STT replica: no session ownership, so two STT pods could consume one session and emit duplicate or garbled finals.

Scaling the `hope-redis` StatefulSet gave N separate databases, which is why state disappeared.

**Per-hop numbers, real ASR** (lab: whisper-large-v3-turbo on vLLM, one pod per GPU on 2× RTX 2000 Ada, one STT pod, one gateway pod, 180 s of speech per stream):

| Streams | EOU→final p50 / p95 | Acked frames lost |
|---|---|---|
| 16 | 0.27 / 0.67 s | 0 |
| 32 | 1.0 / 2.1 s | 0 |
| 64 | 1.7 / 2.7 s | 0 |
| 100 | 17 / 44 s | 0 |
| 130 | 52 / 93 s | 0 |

The knee is the single STT pod, not the GPUs or Redis:
- vLLM stays at ~1 s p50 per request and the GPUs at 52–83 %;
- STT decodes on one event loop and saturates one core.

So the guidance is: scale STT replicas before GPUs. Plan about 30 streams per STT replica, ≥ 32 streams per GPU, and N+1 GPUs.

**What is fixed** (all in the next release):
- One Redis connection spec for standalone, Sentinel and Cluster, used by every TS and Python client; Cluster-safe keys.
- **Audio is acknowledged.**
  - The gateway acks every ~200 ms, only after Redis has the frame on disk (`WAITAOF`), and never past a gap.
  - The SDKs replay unacked audio after a reconnect, and STT drops duplicates by sequence number.
  - Final lab check (30 real-engine sessions × 300 s): 0 of about 450,000 acknowledged audio frames were lost across a Redis kill -9 and five forced restarts, with both the old and the new SDK. Every session resumed after every kill, typically 7–14 s after Redis came back.
- **The writer is a setting** (one connection by default, autopipelining, or a pinned pool). One connection carries 100 streams on `appendfsync everysec` with 0 lost. With `appendfsync always`, only the pool keeps up, because Redis commits the parallel waits together; that is the one case where your pool suggestion is the right fix.
- **Sessions resume on any gateway pod;** a rollout drains with close code 1012.
- **STT runs as several replicas.**
  - Each session is owned by the STT pod that created it, under a fenced lease.
  - A pod that has lost the lease can no longer write results.
  - Per-session calls are routed to the owner.
  - New sessions are placed on the less-loaded of two pods (power of two choices).
  - When a pod dies, a survivor takes its sessions over and resumes from the last published final, keeping utterance numbering and the audio clock.
  - The duplicate finals you would have seen at teardown came from a takeover restarting the audio clock at 0; that is fixed.
  - Lab acceptance (100 real-engine sessions): with 3 STT pods, sessions spread 34/34/32, no session ever had two consumers, and there were 0 duplicate finals in 4,704. Force-killing the busiest pod lost 0 of 125,011 acknowledged audio frames, and a graceful restart lost 0 of 125,022.
  - One known gap: after a force-kill, the survivors take the dead pod's sessions before its replacement is up, and nothing moves them back (50/34/16). It is a follow-up; size each pod for its share plus a lost peer's sessions.
- **vLLM ASR replicas** sit behind one Service (no affinity), and requests spread within 4 %.
  - Killing a vLLM pod lost nothing.
  - Losing a whole GPU node used to drop utterances while the dead endpoint stayed in the Service for ~48 s. STT now uses a 2 s connect timeout and retries a failed connect once on a fresh connection.
- **STT memory is bounded** for audio it does not record, and the end-of-session spike is about halved.
- **Admission is fleet-wide** in Redis, with typed refusals (HTTP 429; WS 1013 with a retry hint). Capacity comes from a calibration sweep on the installed GPUs, not a fixed profile.

**One limit to know about:** an ENTERPRISE tenant holds at most 150 live STT sessions (`maxConcurrentSessions`; PRO 25, STARTER 5) until a platform admin sets a per-tenant override.

If you can, please re-run your vLLM load on the new release and post the p50/p95 of `stt_gateway_audio_xadd_seconds`, `stt_ingest_lag_seconds` and `stt_gateway_relay_lag_seconds`, so we can compare with your setup.
