"""TASK-1176 D-14 spike: does a shorter Whisper encoder context make a request cheaper on vLLM,
and what does it cost in accuracy?

One in-process vLLM 0.33.0 engine per run, built like `apps/vllm` builds it
(`apps/vllm/src/hope_vllm/engine/vllm_backend.py::_engine_args`): float16, max_model_len 448,
max_num_seqs 64, one audio per prompt, stats on, no request logging, the GiB budget as a fraction
of the whole device, `max_num_batched_tokens` left at vLLM's default (as the pool leaves it).
Decoder prompt as `build_decoder_prompt` writes it, temperature 0, max_tokens = 448 - prompt tokens.

Subcommands (GPU): `throughput`, `decode`, `w10`. Subcommand (CPU): `score`.
Outputs carry counts and timings only. `decode` and `w10` write hypothesis text to a file under the
spike's scratch folder on the GPU host (needed to compare engines that never run together); those
files are deleted with the folder and never copied anywhere.

Heat guard (all GPU subcommands): GPU 0 temperature sampled every 5 s; two readings >= 88 C in a
row stop new submissions; every load phase is at most `--phase-s` seconds; before every phase the
card is cooled to `--cool-c` (58 C). The dev pool's request counters are read before and after each
phase (`--pool-metrics`) so a phase that overlapped pool traffic is marked.
GPU 0 only: run with CUDA_VISIBLE_DEVICES=0.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import random
import re
import statistics
import subprocess
import time
import unicodedata
import urllib.request
import uuid

import numpy as np

SR = 16000
HOT_C = 88.0
MAX_MODEL_LEN = 448


# ---------------------------------------------------------------- host readings

def gpu() -> dict[str, float]:
    out = subprocess.run(
        ["nvidia-smi", "--query-gpu=temperature.gpu,utilization.gpu,power.draw,memory.used",
         "--format=csv,noheader,nounits", "-i", "0"],
        capture_output=True, text=True, check=False,
    ).stdout.strip()
    try:
        t, u, p, m = [float(x) for x in out.split(",")]
        return {"temp_c": t, "util_pct": u, "power_w": p, "mem_mib": m}
    except ValueError:
        return {}


def pool_counters(url: str | None) -> dict[str, float] | None:
    """The dev pool's running/waiting gauges and finished-request total (read-only GET)."""
    if not url:
        return None
    try:
        body = urllib.request.urlopen(url, timeout=5).read().decode()
    except Exception as exc:  # noqa: BLE001 - a reading, not a control
        return {"error": str(exc)[:80]}
    vals = {"running": 0.0, "waiting": 0.0, "finished": 0.0}
    for line in body.splitlines():
        if line.startswith("vllm:num_requests_running{"):
            vals["running"] += float(line.rsplit(" ", 1)[1])
        elif line.startswith("vllm:num_requests_waiting{"):
            vals["waiting"] += float(line.rsplit(" ", 1)[1])
        elif line.startswith("vllm:request_success_total{"):
            vals["finished"] += float(line.rsplit(" ", 1)[1])
    return vals


async def cool_to(limit_c: float, max_wait_s: float = 900.0) -> float:
    start = time.monotonic()
    while time.monotonic() - start < max_wait_s:
        t = gpu().get("temp_c", 0.0)
        if t <= limit_c:
            return t
        await asyncio.sleep(5)
    raise SystemExit(f"GPU 0 did not cool to {limit_c} C within {max_wait_s} s")


async def wait_pool_idle(url: str | None, max_wait_s: float = 1800.0) -> dict | None:
    """Wait until the dev pool shows no running or waiting request and no finished-count change."""
    if not url:
        return None
    start = time.monotonic()
    while True:
        a = pool_counters(url)
        await asyncio.sleep(3)
        b = pool_counters(url)
        if a and b and "error" not in a and "error" not in b:
            if a["running"] == 0 and a["waiting"] == 0 and b["running"] == 0 and a["finished"] == b["finished"]:
                return b
        if time.monotonic() - start > max_wait_s:
            raise SystemExit("dev pool did not go idle")
        await asyncio.sleep(10)


# ---------------------------------------------------------------- engine

def build_engine(model_dir: str, gib: float):
    from vllm import AsyncEngineArgs
    from vllm.v1.engine.async_llm import AsyncLLM

    total_gib = 16380 / 1024  # RTX 2000 Ada as nvidia-smi reports it
    util = round(gib / total_gib, 3)
    args = AsyncEngineArgs(
        model=model_dir, served_model_name="ctx-spike", dtype="float16",
        max_model_len=MAX_MODEL_LEN, gpu_memory_utilization=util, max_num_seqs=64,
        enforce_eager=False, limit_mm_per_prompt={"audio": 1},
        disable_log_stats=False, enable_log_requests=False,
    )
    t0 = time.monotonic()
    engine = AsyncLLM.from_engine_args(args)
    sched = engine.vllm_config.scheduler_config
    hf = engine.vllm_config.model_config.hf_config
    facts = {
        "model_dir": model_dir, "gib": gib, "gpu_memory_utilization": util,
        "load_s": round(time.monotonic() - t0, 1),
        "max_source_positions": getattr(hf, "max_source_positions", None),
        "max_num_batched_tokens": sched.max_num_batched_tokens,
        "max_num_encoder_input_tokens": getattr(sched, "max_num_encoder_input_tokens", None),
        "encoder_cache_size": getattr(sched, "encoder_cache_size", None),
        "gpu_after_load": gpu(),
    }
    return engine, facts


def decoder_prompt(lang: str) -> str:
    return f"<|startoftranscript|><|{lang}|><|transcribe|><|notimestamps|>"


async def run_one(engine, clip: np.ndarray, lang: str) -> dict:
    from vllm import SamplingParams
    from vllm.inputs import ExplicitEncoderDecoderPrompt, TextPrompt

    prompt = ExplicitEncoderDecoderPrompt(
        encoder_prompt=TextPrompt(prompt="", multi_modal_data={"audio": (clip.astype(np.float32), SR)}),
        decoder_prompt=TextPrompt(prompt=decoder_prompt(lang)),
    )
    # 4 decoder-prompt tokens (each special token is one id); budget = the rest of the context
    params = SamplingParams(temperature=0.0, max_tokens=MAX_MODEL_LEN - 4, skip_special_tokens=True)
    t0 = time.perf_counter()
    final = None
    async for out in engine.generate(prompt, params, f"ctx-{uuid.uuid4()}"):
        final = out
    lat = time.perf_counter() - t0
    comp = final.outputs[0] if final is not None and final.outputs else None
    m = getattr(final, "metrics", None)
    rec = {
        "latency_s": lat,
        "tokens": len(comp.token_ids) if comp else 0,
        "finish": comp.finish_reason if comp else None,
        "text": comp.text.strip() if comp else "",
    }
    try:
        q, s, f, la = m.queued_ts, m.scheduled_ts, m.first_token_ts, m.last_token_ts
        if s >= q > 0 and f >= s:
            rec["queue_ms"] = (s - q) * 1000
            rec["prefill_ms"] = (f - s) * 1000  # encoder + first decoder step
            rec["decode_ms"] = (la - f) * 1000
    except AttributeError:
        pass
    return rec


class Guard:
    """Temperature watcher + phase timer shared by every GPU subcommand."""

    def __init__(self, phase_s: float, cool_c: float, pool_url: str | None):
        self.phase_s, self.cool_c, self.pool_url = phase_s, cool_c, pool_url
        self.samples: list[dict] = []
        self.hot_stops = 0
        self.pool_overlap = 0

    async def phase(self, body, label: str) -> dict:
        """Cool, check the pool, run `body(stop_event)` until it returns or the guard stops it."""
        await wait_pool_idle(self.pool_url)
        start_temp = await cool_to(self.cool_c)
        before = pool_counters(self.pool_url)
        stop = asyncio.Event()
        samples: list[dict] = []
        hot = 0

        async def watch():
            nonlocal hot
            while not stop.is_set():
                g = gpu()
                samples.append(g)
                hot = hot + 1 if g.get("temp_c", 0) >= HOT_C else 0
                if hot >= 2:
                    self.hot_stops += 1
                    stop.set()
                    return
                await asyncio.sleep(5)

        watcher = asyncio.create_task(watch())
        timer = asyncio.get_running_loop().call_later(self.phase_s, stop.set)
        t0 = time.monotonic()
        result = await body(stop)
        elapsed = time.monotonic() - t0
        stop.set()
        timer.cancel()
        await watcher
        after = pool_counters(self.pool_url)
        overlap = bool(before and after and "error" not in before and "error" not in after
                       and after["finished"] != before["finished"])
        self.pool_overlap += overlap
        info = {
            "label": label, "start_temp_c": start_temp, "elapsed_s": round(elapsed, 1),
            "hot_stop": hot >= 2,
            "pool_requests_during_phase": (after["finished"] - before["finished"]) if overlap else 0,
            "gpu_util_avg": round(statistics.mean(s.get("util_pct", 0) for s in samples), 0) if samples else None,
            "gpu_power_avg_w": round(statistics.mean(s.get("power_w", 0) for s in samples), 0) if samples else None,
            "gpu_temp_peak_c": max((s.get("temp_c", 0) for s in samples), default=None),
            "gpu_mem_peak_mib": max((s.get("mem_mib", 0) for s in samples), default=None),
        }
        return {"phase": info, "result": result}


async def run_jobs(engine, guard: Guard, jobs: list[tuple[str, np.ndarray, str]], conc: int, label: str) -> dict:
    """Decode the jobs (id, audio, lang) under the guard in ONE phase (the engine is never held
    loaded through a cool-down); jobs a heat or time stop left undone come back as `pending`,
    for a fresh process to finish with `--resume`."""
    results: dict[str, dict] = {}
    phases = []
    pending = list(jobs)
    if pending:
        async def body(stop: asyncio.Event):
            sem = asyncio.Semaphore(conc)
            taken: list[tuple[str, np.ndarray, str]] = []

            async def one(job):
                async with sem:
                    if stop.is_set():
                        return
                    taken.append(job)
                    results[job[0]] = await run_one(engine, job[1], job[2])

            await asyncio.gather(*[one(j) for j in pending])
            return [j[0] for j in taken]

        out = await guard.phase(body, f"{label}#{len(phases)}")
        phases.append(out["phase"])
        done = set(out["result"])
        pending = [j for j in pending if j[0] not in done]
    return {"results": results, "phases": phases, "pending": [j[0] for j in pending]}


def resumed(path: str | None) -> dict:
    return json.load(open(path)) if path else {}


# ---------------------------------------------------------------- subcommands (GPU)

async def cmd_throughput(a) -> None:
    engine, facts = build_engine(a.model_dir, a.gib)
    z, _ = load_windows(a.windows)
    audio = z["__stream__"]
    rng = random.Random(1176)
    guard = Guard(a.phase_s, a.cool_c, a.pool_metrics)
    out = {"engine": facts, "lang": a.lang, "steps": []}

    # warm-up (also proves the engine decodes): sequential then a small burst
    for w in (7.0, 2.0):
        n = int(w * SR)
        for _ in range(3):
            off = rng.randrange(0, len(audio) - n)
            await run_one(engine, audio[off:off + n], a.lang)
    for window_s in [float(x) for x in a.window_s.split(",")]:
        n = int(window_s * SR)
        for conc in [int(x) for x in a.ladder.split(",")]:
            done: list[dict] = []
            t_ref = [0.0]

            async def body(stop: asyncio.Event):
                t_ref[0] = time.monotonic()

                async def worker():
                    while not stop.is_set():
                        off = rng.randrange(0, len(audio) - n)
                        r = await run_one(engine, audio[off:off + n], a.lang)
                        r["t_done"] = time.monotonic() - t_ref[0]
                        r.pop("text", None)
                        done.append(r)

                await asyncio.gather(*[worker() for _ in range(conc)])
                return None

            ph = await guard.phase(body, f"w{window_s}-c{conc}")
            info = ph["phase"]
            # count only requests finished inside [discard, stop]; in-flight ones after stop are dropped
            stop_at = min(a.phase_s, info["elapsed_s"])
            counted = [d for d in done if a.discard_s <= d["t_done"] <= stop_at]
            span = max(1e-6, stop_at - a.discard_s)
            lats = sorted(d["latency_s"] for d in counted)

            def mean(key):
                v = [d[key] for d in counted if key in d]
                return round(statistics.mean(v), 1) if v else None

            per_tok = [d["decode_ms"] / (d["tokens"] - 1) for d in counted if "decode_ms" in d and d["tokens"] > 1]
            step = {
                "window_s": window_s, "in_flight": conc, **info,
                "completed_counted": len(counted),
                "requests_per_s": round(len(counted) / span, 2),
                "latency_p50_s": round(lats[len(lats) // 2], 3) if lats else None,
                "latency_p95_s": round(lats[int(0.95 * (len(lats) - 1))], 3) if lats else None,
                "tokens_mean": round(statistics.mean(d["tokens"] for d in counted), 1) if counted else None,
                "queue_ms_mean": mean("queue_ms"), "prefill_ms_mean": mean("prefill_ms"),
                "decode_ms_mean": mean("decode_ms"),
                "decode_ms_per_token_mean": round(statistics.mean(per_tok), 2) if per_tok else None,
                "finish_length": sum(1 for d in counted if d["finish"] == "length"),
                "empty_outputs": sum(1 for d in counted if d["tokens"] == 0),
            }
            out["steps"].append(step)
            print(json.dumps(step), flush=True)
            json.dump(out, open(a.out, "w"), indent=1)
    out["hot_stops"], out["pool_overlap_phases"] = guard.hot_stops, guard.pool_overlap
    json.dump(out, open(a.out, "w"), indent=1)
    engine.shutdown()


def load_windows(path: str) -> tuple[dict, dict]:
    """`<dir>/windows.json` + `<dir>/payload.xz` (8-bit mu-law, see prep_windows.py) ->
    ({piece id or accuracy window id: float32 audio}, meta). `path` is the windows.json path."""
    import lzma
    import os
    meta = json.load(open(path))
    u = np.frombuffer(lzma.decompress(open(os.path.join(os.path.dirname(path), "payload.xz"), "rb").read()), dtype=np.uint8)
    y = u.astype(np.float64) / 255 * 2 - 1
    audio = (np.sign(y) * (np.power(256.0, np.abs(y)) - 1) / 255).astype(np.float32)
    z = {p["id"]: audio[p["offset"]:p["offset"] + p["length"]] for p in meta["pieces"]}
    for w in meta["accuracy"]:
        z[w["id"]] = z[w["audio"]][w["start"]:w["end"]]
    z["__stream__"] = audio
    return z, meta


def ml_clips(root: str, sets: list[str]) -> list[tuple[str, np.ndarray]]:
    """Public Malayalam clips read by path (`<root>/<set>/<id>/audio.wav`); never copied."""
    import glob
    import wave
    out = []
    for s in sets:
        for d in sorted(glob.glob(f"{root}/{s}/*/audio.wav")):
            with wave.open(d) as w:
                assert w.getframerate() == SR and w.getnchannels() == 1
                pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
            out.append((f"{s}/{d.split('/')[-2]}", pcm))
    return out


async def cmd_decode(a) -> None:
    engine, facts = build_engine(a.model_dir, a.gib)
    guard = Guard(a.phase_s, a.cool_c, a.pool_metrics)
    z, meta = load_windows(a.windows)
    jobs = []
    for lang in a.langs.split(","):
        for w in meta["accuracy"]:
            jobs.append((f"syn/{lang}/{w['id']}", z[w["id"]], lang))
    if a.ml_root:
        for cid, pcm in ml_clips(a.ml_root, a.ml_sets.split(",")):
            jobs.append((f"ml/ml/{cid}", pcm, "ml"))
    prev = resumed(a.resume)
    run0 = (prev.get("runs") or [{"rep": 0, "phases": [], "results": {}}])[0]
    order = [j for j in jobs if j[0] not in run0["results"]]
    random.Random(0).shuffle(order)
    r = await run_jobs(engine, guard, order, a.conc, f"decode-{len(run0['phases'])}")
    run0["phases"] += r["phases"]
    run0["results"].update(r["results"])
    out = {"engine": prev.get("engine", facts), "engines_loaded": prev.get("engines_loaded", []) + [facts],
           "runs": [run0], "pending": len(r["pending"]),
           "hot_stops": prev.get("hot_stops", 0) + guard.hot_stops,
           "pool_overlap_phases": prev.get("pool_overlap_phases", 0) + guard.pool_overlap}
    json.dump(out, open(a.out, "w"))  # holds text: scratch folder on the GPU host only
    engine.shutdown()
    print(json.dumps({"done": len(run0["results"]), "pending": len(r["pending"]), "phase": r["phases"][-1] if r["phases"] else None}), flush=True)


def split_spans(audio: np.ndarray, max_s: float) -> list[tuple[int, int]]:
    """Verbatim algorithm of `apps/stt/src/stt/streaming/whisper_cpp_asr.py` `_split_spans` +
    `_quietest_in_range` (used by `vllm_asr.split_windows`): greedy, cut at the lowest-RMS 30 ms
    frame in the back half of each window."""
    n = len(audio)
    max_len = int(max_s * SR)
    if n <= max_len:
        return [(0, n)]
    min_len = max(1, int(max_len * 0.5))

    def quietest(lo: int, hi: int) -> int:
        lo = max(1, min(lo, n - 1))
        hi = max(lo + 1, min(hi, n))
        win, step = 480, 240
        best_i, best_e = hi, float("inf")
        for j in range(lo, hi, step):
            frame = audio[j:j + win]
            e = float(np.mean(frame * frame)) if frame.size else float("inf")
            if e < best_e:
                best_e, best_i = e, j
        return best_i

    spans, i = [], 0
    while i < n:
        if n - i <= max_len:
            spans.append((i, n))
            break
        cut = quietest(i + min_len, i + max_len)
        if cut <= i:
            cut = i + max_len
        spans.append((i, cut))
        i = cut
    return spans


def ml_pieces(root: str, sets: list[str]) -> list[dict]:
    """Consecutive public Malayalam clips of one set joined with 300 ms of silence into pieces of
    12-14 s and 24-28 s (a longer-utterance proxy; each clip is one read sentence)."""
    clips = ml_clips(root, sets)
    gap = np.zeros(int(0.3 * SR), dtype=np.float32)
    out = []
    for lo, hi in ((12.0, 14.0), (24.0, 28.0)):
        for s in sets:
            mine = [(cid, pcm) for cid, pcm in clips if cid.startswith(s + "/")]
            i = 0
            while i < len(mine):
                j, total = i, 0.0
                while j < len(mine) and total + len(mine[j][1]) / SR + (0.3 if j > i else 0) <= hi:
                    total += len(mine[j][1]) / SR + (0.3 if j > i else 0)
                    j += 1
                if j > i and total >= lo:
                    parts = []
                    for k in range(i, j):
                        parts += ([gap] if k > i else []) + [mine[k][1]]
                    out.append({"id": f"ml-{s}-p{int(hi)}-{i:03d}", "set": s, "lang": "ml", "nominal_s": int(hi),
                                "seconds": round(total, 2), "members": [c for c, _ in mine[i:j]],
                                "pcm": np.concatenate(parts)})
                    i = j
                else:
                    i += 1
    return out


async def cmd_w10(a) -> None:
    engine, facts = build_engine(a.model_dir, a.gib)
    guard = Guard(a.phase_s, a.cool_c, a.pool_metrics)
    z, meta = load_windows(a.windows)
    pieces = [(p["id"], z[p["audio"]], p["lang"]) for p in meta["w10"]]
    extra = ml_pieces(a.ml_root, a.ml_sets.split(",")) if a.ml_root else []
    pieces += [(p["id"], p["pcm"], p["lang"]) for p in extra]
    jobs, plan = [], {}
    for pid, pcm, lang in pieces:
        jobs.append((f"{pid}/one", pcm, lang))
        spans = split_spans(pcm, a.split_s)
        plan[pid] = len(spans)
        for k, (s, e) in enumerate(spans):
            jobs.append((f"{pid}/split{k:02d}", pcm[s:e], lang))
    prev = resumed(a.resume)
    have = prev.get("results", {})
    r = await run_jobs(engine, guard, [j for j in jobs if j[0] not in have], a.conc, f"w10-{len(prev.get('phases', []))}")
    out = {"engine": prev.get("engine", facts), "split_s": a.split_s, "spans_per_piece": plan,
           "ml_pieces": [{k: v for k, v in p.items() if k != "pcm"} for p in extra],
           "phases": prev.get("phases", []) + r["phases"], "results": {**have, **r["results"]},
           "pending": len(r["pending"]), "hot_stops": prev.get("hot_stops", 0) + guard.hot_stops,
           "pool_overlap_phases": prev.get("pool_overlap_phases", 0) + guard.pool_overlap}
    json.dump(out, open(a.out, "w"))  # holds text: scratch folder on the GPU host only
    engine.shutdown()
    print(json.dumps({"done": len(out["results"]), "pending": len(r["pending"]), "phase": r["phases"][-1] if r["phases"] else None}), flush=True)


# ---------------------------------------------------------------- scoring (CPU)

def norm(s: str) -> str:
    s = unicodedata.normalize("NFC", s).lower()
    s = "".join(" " if unicodedata.category(c).startswith(("P", "S")) else c for c in s)
    return re.sub(r"\s+", " ", s).strip()


def edits(r: list, h: list) -> int:
    if not r:
        return len(h)
    prev = list(range(len(h) + 1))
    for i, x in enumerate(r, 1):
        cur = [i] + [0] * len(h)
        for j, y in enumerate(h, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y))
        prev = cur
    return prev[-1]


def loop_like(text: str) -> bool:
    """A repetition loop: an n-gram (n <= 4 words) repeated 4+ times in a row, or a 3-30 char
    sequence repeated 4+ times in a row."""
    w = norm(text).split()
    for n in range(1, 5):
        for i in range(0, max(0, len(w) - 4 * n + 1)):
            g = w[i:i + n]
            if all(w[i + k * n:i + (k + 1) * n] == g for k in range(1, 4)):
                return True
    return re.search(r"(.{3,30})\1{3,}", norm(text).replace(" ", "")) is not None


def corpus(pairs: list[tuple[str, str]]) -> dict:
    we = wn = ce = cn = 0
    for ref, hyp in pairs:
        r, h = norm(ref), norm(hyp)
        we += edits(r.split(), h.split()); wn += max(1, len(r.split()))
        ce += edits(list(r), list(h)); cn += max(1, len(r))
    return {"n": len(pairs), "wer": round(we / wn, 4) if pairs else None, "cer": round(ce / cn, 4) if pairs else None}


def outcome_counts(recs: list[dict]) -> dict:
    return {
        "n": len(recs),
        "empty": sum(1 for r in recs if not norm(r["text"])),
        "hit_token_limit": sum(1 for r in recs if r["finish"] == "length"),
        "repetition_loop": sum(1 for r in recs if loop_like(r["text"])),
        "tokens_mean": round(statistics.mean(r["tokens"] for r in recs), 1) if recs else None,
    }


def cmd_score(a) -> None:
    meta = json.load(open(a.windows))
    refs = {f"syn/{lang}/{w['id']}": w["ref"] for w in meta["accuracy"] for lang in ("en", "ml")}
    ml_refs = {}
    if a.ml_root:
        import glob
        for s in a.ml_sets.split(","):
            for d in sorted(glob.glob(f"{a.ml_root}/{s}/*/transcript.txt")):
                ml_refs[f"ml/ml/{s}/{d.split('/')[-2]}"] = open(d).read().strip()
    refs.update(ml_refs)
    engines = {}
    for spec in a.hyp:
        name, path = spec.split("=", 1)
        engines[name] = json.load(open(path))
    base = engines[a.baseline]["runs"][0]["results"]
    groups = sorted({k.rsplit("/", 1)[0] if k.startswith("syn/") else "/".join(k.split("/")[:3]) for k in base})
    report = {"groups": groups, "engines": {}}
    for name, data in engines.items():
        per_rep = []
        for run in data["runs"]:
            res = run["results"]
            g_out = {}
            for g in groups:
                keys = sorted(k for k in res if k.startswith(g + "/"))
                recs = [res[k] for k in keys]
                g_out[g] = {
                    "vs_reference": corpus([(refs[k], res[k]["text"]) for k in keys if k in refs]),
                    "vs_baseline_rep0": corpus([(base[k]["text"], res[k]["text"]) for k in keys if k in base and norm(base[k]["text"])]),
                    "identical_to_baseline_rep0": sum(1 for k in keys if k in base and norm(base[k]["text"]) == norm(res[k]["text"])),
                    **outcome_counts(recs),
                }
            per_rep.append({"rep": run["rep"], "groups": g_out})
        report["engines"][name] = {"engine": data["engine"], "reps": per_rep}
    json.dump(report, open(a.out, "w"), indent=1)
    print(json.dumps(report, indent=1))


def cmd_score_w10(a) -> None:
    meta = json.load(open(a.windows))
    data = json.load(open(a.hyp[0]))
    res = data["results"]
    out = {"split_s": data["split_s"], "groups": {}}
    items = list(meta["w10"])
    for p in data.get("ml_pieces", []):
        refs = [open(f"{a.ml_root}/{c}/transcript.txt").read().strip() for c in p["members"]]
        items.append({**p, "ref": " ".join(refs)})
    for p in items:
        g = f"{p['set']}-{p['nominal_s']}s-{p['lang']}"
        one = res[f"{p['id']}/one"]
        parts = [res[f"{p['id']}/split{k:02d}"] for k in range(data["spans_per_piece"][p["id"]])]
        joined = " ".join(x["text"] for x in parts if x["text"])
        e = out["groups"].setdefault(g, {"pairs_one": [], "pairs_split": [], "one": [], "split": [], "windows": 0, "dur": []})
        e["pairs_one"].append((p["ref"], one["text"]))
        e["pairs_split"].append((p["ref"], joined))
        e["one"].append(one)
        e["split"].extend(parts)
        e["windows"] += len(parts)
        e["dur"].append(p["seconds"])
    for g, e in out["groups"].items():
        out["groups"][g] = {
            "pieces": len(e["pairs_one"]), "seconds_mean": round(statistics.mean(e["dur"]), 1),
            "split_windows": e["windows"],
            "one_window_vs_reference": corpus(e["pairs_one"]),
            "split_7s_vs_reference": corpus(e["pairs_split"]),
            "one_window_outcomes": outcome_counts(e["one"]),
            "split_window_outcomes": outcome_counts(e["split"]),
        }
    json.dump(out, open(a.out, "w"), indent=1)
    print(json.dumps(out, indent=1))


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    def gpu_args(p):
        p.add_argument("--model-dir", required=True)
        p.add_argument("--gib", type=float, default=6.0)
        p.add_argument("--phase-s", type=float, default=30.0)
        p.add_argument("--cool-c", type=float, default=58.0)
        p.add_argument("--pool-metrics", default=None)
        p.add_argument("--out", required=True)

    p = sub.add_parser("throughput"); gpu_args(p)
    p.add_argument("--windows", required=True, help="windows.json (payload.xz beside it)")
    p.add_argument("--window-s", default="7,2"); p.add_argument("--ladder", default="1,4,16")
    p.add_argument("--discard-s", type=float, default=5.0); p.add_argument("--lang", default="ml")
    p = sub.add_parser("decode"); gpu_args(p)
    p.add_argument("--windows", required=True); p.add_argument("--langs", default="ml,en")
    p.add_argument("--ml-root"); p.add_argument("--ml-sets", default="ml_short,ml_gmasc")
    p.add_argument("--conc", type=int, default=16); p.add_argument("--resume")
    p = sub.add_parser("w10"); gpu_args(p); p.add_argument("--resume")
    p.add_argument("--windows", required=True); p.add_argument("--split-s", type=float, default=7.0)
    p.add_argument("--conc", type=int, default=16); p.add_argument("--ml-root")
    p.add_argument("--ml-sets", default="ml_short,ml_gmasc")
    p = sub.add_parser("score")
    p.add_argument("--windows", required=True); p.add_argument("--hyp", nargs="+", required=True)
    p.add_argument("--baseline", default="ctx1500"); p.add_argument("--ml-root")
    p.add_argument("--ml-sets", default="ml_short,ml_gmasc"); p.add_argument("--out", required=True)
    p = sub.add_parser("score-w10")
    p.add_argument("--windows", required=True); p.add_argument("--hyp", nargs=1, required=True)
    p.add_argument("--ml-root")
    p.add_argument("--out", required=True)
    a = ap.parse_args()
    if a.cmd == "score":
        cmd_score(a)
    elif a.cmd == "score-w10":
        cmd_score_w10(a)
    else:
        asyncio.run({"throughput": cmd_throughput, "decode": cmd_decode, "w10": cmd_w10}[a.cmd](a))


if __name__ == "__main__":
    main()
