"""TASK-1174 / TASK-1176 spike: does the vLLM Whisper encoder batch?

Starts ONE in-process vLLM engine the way `apps/vllm` does (`vllm_backend.py::_engine_args`,
whisper family), with `max_num_batched_tokens` either left at vLLM's default or set, then
measures closed-loop throughput at a ladder of concurrency levels.

Synthetic audio only. Counts and timings only: no transcript is printed or stored.
GPU 0 only (set CUDA_VISIBLE_DEVICES=0 outside). Stops a step when GPU 0 reads >= 88 C twice.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import statistics
import subprocess
import time
import uuid
import wave

import numpy as np

SAMPLE_RATE = 16000
HOT_C = 88


def gpu() -> dict[str, float]:
    out = subprocess.run(
        [
            "nvidia-smi",
            "--query-gpu=temperature.gpu,utilization.gpu,power.draw,memory.used",
            "--format=csv,noheader,nounits",
            "-i",
            "0",
        ],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.strip()
    try:
        t, u, p, m = [float(x) for x in out.split(",")]
        return {"temp_c": t, "util_pct": u, "power_w": p, "mem_mib": m}
    except ValueError:
        return {}


def load_audio(path: str) -> np.ndarray:
    with wave.open(path) as w:
        sr, ch, n = w.getframerate(), w.getnchannels(), w.getnframes()
        pcm = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        pcm = pcm.reshape(-1, ch).mean(axis=1)
    if sr != SAMPLE_RATE:
        x = np.linspace(0, len(pcm) - 1, int(len(pcm) * SAMPLE_RATE / sr))
        pcm = np.interp(x, np.arange(len(pcm)), pcm).astype(np.float32)
    return pcm


async def cool_to(limit_c: float, max_wait_s: float = 420.0) -> float:
    start = time.monotonic()
    while time.monotonic() - start < max_wait_s:
        t = gpu().get("temp_c", 0.0)
        if t <= limit_c:
            return t
        await asyncio.sleep(5)
    return gpu().get("temp_c", 0.0)


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-dir", required=True)
    ap.add_argument("--wav", required=True)
    ap.add_argument("--budget", type=int, default=0, help="max_num_batched_tokens; 0 = vLLM default")
    ap.add_argument("--ladder", default="1,4,16,64")
    ap.add_argument("--window-s", type=float, default=7.0)
    ap.add_argument("--step-s", type=float, default=25.0)
    ap.add_argument("--discard-s", type=float, default=5.0)
    ap.add_argument("--gpu-util", type=float, default=0.40)
    ap.add_argument("--max-num-seqs", type=int, default=64)
    ap.add_argument("--cool-c", type=float, default=58.0)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    from vllm import AsyncEngineArgs, SamplingParams
    from vllm.inputs import ExplicitEncoderDecoderPrompt, TextPrompt
    from vllm.v1.engine.async_llm import AsyncLLM

    kw: dict = dict(
        model=a.model_dir,
        served_model_name="spike",
        dtype="float16",
        max_model_len=448,
        gpu_memory_utilization=a.gpu_util,
        max_num_seqs=a.max_num_seqs,
        enforce_eager=False,
        limit_mm_per_prompt={"audio": 1},
        disable_log_stats=True,
        enable_log_requests=False,
    )
    if a.budget > 0:
        kw["max_num_batched_tokens"] = a.budget
    t_start = time.monotonic()
    engine = AsyncLLM.from_engine_args(AsyncEngineArgs(**kw))
    load_s = time.monotonic() - t_start

    sched = None
    for attr in ("vllm_config",):
        cfg = getattr(engine, attr, None)
        if cfg is not None:
            sched = getattr(cfg, "scheduler_config", None)
    effective = {
        k: getattr(sched, k, None)
        for k in ("max_num_batched_tokens", "max_num_encoder_input_tokens", "encoder_cache_size", "max_num_seqs")
    }

    audio = load_audio(a.wav)
    win = int(a.window_s * SAMPLE_RATE)
    decoder_text = "<|startoftranscript|><|en|><|transcribe|><|notimestamps|>"
    rng = random.Random(1174)

    async def one() -> tuple[float, int]:
        off = rng.randrange(0, max(1, len(audio) - win))
        clip = audio[off : off + win]
        prompt = ExplicitEncoderDecoderPrompt(
            encoder_prompt=TextPrompt(prompt="", multi_modal_data={"audio": (clip, SAMPLE_RATE)}),
            decoder_prompt=TextPrompt(prompt=decoder_text),
        )
        params = SamplingParams(temperature=0.0, max_tokens=440, skip_special_tokens=True)
        t0 = time.perf_counter()
        final = None
        async for output in engine.generate(prompt, params, f"spike-{uuid.uuid4()}"):
            final = output
        toks = len(final.outputs[0].token_ids) if final is not None and final.outputs else 0
        return time.perf_counter() - t0, toks

    # warm-up: sequential, then a small burst
    for _ in range(3):
        await one()
    await asyncio.gather(*[one() for _ in range(4)])

    steps = []
    result = {
        "budget_requested": a.budget or None,
        "effective": effective,
        "engine_load_s": round(load_s, 1),
        "window_s": a.window_s,
        "max_num_seqs": a.max_num_seqs,
        "gpu_memory_utilization": a.gpu_util,
        "gpu_after_load": gpu(),
        "steps": steps,
    }
    for conc in [int(x) for x in a.ladder.split(",")]:
        start_temp = await cool_to(a.cool_c)
        done: list[tuple[float, float, int]] = []  # (finish time, latency, tokens)
        samples: list[dict[str, float]] = []
        stop = asyncio.Event()
        hot = 0
        t0 = time.monotonic()

        async def worker() -> None:
            while not stop.is_set():
                lat, toks = await one()
                done.append((time.monotonic() - t0, lat, toks))

        async def watch() -> None:
            nonlocal hot
            while not stop.is_set():
                g = gpu()
                samples.append(g)
                hot = hot + 1 if g.get("temp_c", 0) >= HOT_C else 0
                if hot >= 2:
                    stop.set()
                    return
                await asyncio.sleep(4)

        tasks = [asyncio.create_task(worker()) for _ in range(conc)]
        watcher = asyncio.create_task(watch())
        try:
            await asyncio.wait_for(stop.wait(), timeout=a.step_s)
        except asyncio.TimeoutError:
            pass
        stopped_hot = stop.is_set()
        elapsed = time.monotonic() - t0
        stop.set()
        await asyncio.gather(*tasks)  # let in-flight requests finish
        await watcher
        counted = [d for d in done if a.discard_s <= d[0] <= elapsed]
        span = max(1e-6, elapsed - a.discard_s)
        lats = sorted(d[1] for d in counted)
        step = {
            "concurrency": conc,
            "start_temp_c": start_temp,
            "elapsed_s": round(elapsed, 1),
            "stopped_by_heat_guard": stopped_hot,
            "completed_in_window": len(counted),
            "requests_per_s": round(len(counted) / span, 2),
            "audio_s_per_s": round(len(counted) * a.window_s / span, 1),
            "latency_p50_s": round(statistics.median(lats), 3) if lats else None,
            "latency_p95_s": round(lats[int(0.95 * (len(lats) - 1))], 3) if lats else None,
            "tokens_mean": round(statistics.mean(d[2] for d in counted), 1) if counted else None,
            "gpu_util_avg": round(statistics.mean(s.get("util_pct", 0) for s in samples), 0) if samples else None,
            "gpu_power_avg_w": round(statistics.mean(s.get("power_w", 0) for s in samples), 0) if samples else None,
            "gpu_temp_peak_c": max((s.get("temp_c", 0) for s in samples), default=None),
            "gpu_mem_peak_mib": max((s.get("mem_mib", 0) for s in samples), default=None),
        }
        steps.append(step)
        print(json.dumps(step), flush=True)
        with open(a.out, "w") as f:
            json.dump(result, f, indent=1)

    with open(a.out, "w") as f:
        json.dump(result, f, indent=1)
    print("EFFECTIVE", json.dumps(effective), flush=True)
    engine.shutdown()


if __name__ == "__main__":
    asyncio.run(main())
